import { ArtifactType, NodeStatus, NodeType, Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";

import * as contextEngine from "@/src/hcr/context-engine/engine";
import {
  agentTypeForNode,
  agentConfigProvider,
  hashAgentConfig,
} from "@/src/hcr/agent-config";
import type { AgentConfig } from "@/src/hcr/agent-config";
import { runAgentTurn } from "@/src/hcr/agent-turn";
import type { AgentTurnEvent } from "@/src/hcr/agent-turn";
import type { CallerContextInputs, ContextResult } from "@/src/hcr/context-engine";
import { createArtifact } from "@/src/runtime/artifacts/create-artifact";
import { executeToolWithAudit } from "@/lib/tool-executor";
import { tools } from "@/lib/tools";
import {
  githubToolDefinitions,
  hasGitHubReadAccess,
} from "@/src/runtime/github/tools";
import { getEmbeddingsWithCache } from "@/lib/embeddings";
import {
  callRoutedChat,
  estimateMessagesTokens,
  getProviderCapabilitiesOrNull,
  NoEligibleModelError,
  ProviderUnavailableError,
  resolveLocalOnly,
  routeModel,
} from "@/src/providers";
import type { RouteRequirements, ToolDefinition } from "@/src/providers";
import { assertModelTokenBudget } from "@/src/runtime/model-budget";
import { checksAvailable } from "@/src/runtime/checks";
import { markNotesRead, mustHold, steeringNotes } from "@/src/runtime/control";
import { catalogTools, USE_TOOL } from "@/src/runtime/catalog";
import { isMcpTool } from "@/src/runtime/mcp/tools";
import { requestedSkills } from "@/src/runtime/skills";
import { clearTurns, loadTurnProgress, saveTurn } from "@/src/runtime/turns";
import { handleToolCompletion } from "@/lib/toolCompletion";
import { validateArtifact } from "./types/artifact-validators";
import {
  markExecutionRunning,
  markNodeRunning,
  parkNode,
} from "@/src/runtime/state/transitions";
import { resolveContextBudget, resolveNodeBudget } from "@/src/runtime/budgets";
import { NodeConfig } from "./types/node-config";

export interface ExecuteNodeInput {
  projectId: string;
  userId: string;
  workflowId: string;
  executionId: string;
  nodeId: string;
  prompt: string;
  nodeConfig: NodeConfig;
  /**
   * Retained caller contract for compatibility. The Context Engine resolves
   * artifacts by policy, so this is not read here.
   */
  inputArtifactId?: string | null;
  /**
   * Orchestrator attempt number. Recorded on the node and in the running
   * event so a retry is visible as a distinct attempt, not a duplicate.
   */
  attempt?: number;
}

export interface ExecuteNodeResult {
  artifactId: string | null;
  /** True when the node stopped on a budget rather than finishing cleanly. */
  incomplete: boolean;
  /** True when the user paused the build; run the node again to continue. */
  held: boolean;
  nodeType: NodeType;
  workflowId: string;
  executionId: string;
  projectId: string;
  userId: string;
  prompt: string;
}

function cleanAndParseJSON(content: string, artifactType: ArtifactType) {
  const jsonMatch = content.match(/\{[\s\S]*\}/);
  const jsonStr = jsonMatch ? jsonMatch[0] : content;
  const parsed = JSON.parse(jsonStr);
  return validateArtifact(artifactType, parsed);
}

async function requestNodeContext(
  identity: { projectId: string; executionId: string; nodeId: string },
  nodeConfig: NodeConfig,
  prompt: string,
  callerInputs: Omit<CallerContextInputs, "systemPrompt" | "outputMode">,
  limitTokens: number,
): Promise<ContextResult> {
  const context = await contextEngine.buildContext(
    {
      projectId: identity.projectId,
      executionId: identity.executionId,
      nodeId: identity.nodeId,
      agentType: agentTypeForNode(nodeConfig.nodeType),
      task: callerInputs.currentContext.currentTask,
      prompt,
      policy: nodeConfig.contextConfig,
      budget: { limitTokens },
    },
    {
      ...callerInputs,
      systemPrompt: nodeConfig.systemPrompt,
      outputMode: nodeConfig.outputMode,
    },
  );

  // Provenance only: kinds, labels, statuses, counts. No source content.
  await prisma.runtimeEvent.create({
    data: {
      executionId: identity.executionId,
      nodeId: identity.nodeId,
      type: "context.assembled",
      payload: {
        nodeType: nodeConfig.nodeType,
        fingerprint: context.fingerprint,
        // Budget is a plain record; the cast satisfies Prisma's JSON input.
        budget: context.budget as unknown as Prisma.InputJsonValue,
        sources: context.sources.map((source) => ({
          kind: source.kind,
          label: source.label,
          status: source.status,
          inclusion: source.inclusion,
          reason: source.reason ?? null,
        })),
      },
    },
  });

  return context;
}

/**
 * Records the routing decision (not the prompt) so an operator can explain
 * which model ran and why, and whether local-only was enforced.
 */
async function recordModelRouted(
  executionId: string,
  nodeId: string,
  nodeType: NodeType,
  decision: Awaited<ReturnType<typeof callRoutedChat>>["decision"],
  attempts: number,
) {
  await prisma.runtimeEvent.create({
    data: {
      executionId,
      nodeId,
      type: "model.routed",
      payload: {
        nodeType,
        modelId: decision.modelId,
        providerId: decision.providerId,
        model: decision.model.model,
        reason: decision.reason,
        localOnly: decision.localOnly,
        contextWindow: decision.contextWindow,
        maxPromptTokens: decision.maxPromptTokens,
        requiredOutputTokens: decision.requiredOutputTokens,
        estimatedPromptTokens: decision.estimatedPromptTokens,
        attempts,
        candidates: decision.candidates.slice(0, 8).map((candidate) => ({
          id: candidate.id,
          eligible: candidate.eligible,
          reason: candidate.reason,
        })),
      },
    },
  });
}

function createModelAdapter(input: {
  executionId: string;
  nodeId: string;
  nodeType: NodeType;
  requirements: RouteRequirements;
}) {
  return {
    async call({
      messages,
      tools,
      responseFormat,
    }: {
      messages: Parameters<typeof callRoutedChat>[1]["messages"];
      tools: Parameters<typeof callRoutedChat>[1]["tools"];
      responseFormat?: "text" | "json";
    }) {
      await assertModelTokenBudget(input.executionId);
      try {
        const { result, decision, attempts } = await callRoutedChat(
          {
            ...input.requirements,
            estimatedPromptTokens: estimateMessagesTokens(messages),
          },
          { messages, tools, responseFormat },
        );
        await recordModelRouted(
          input.executionId,
          input.nodeId,
          input.nodeType,
          decision,
          attempts,
        );
        return result;
      } catch (error) {
        // Record why routing failed without persisting prompts or model
        // output. A failed route is evidence for the operator, not a payload.
        const payload =
          error instanceof ProviderUnavailableError
            ? {
                category: error.category,
                attempts: error.attempts,
                modelsTried: error.modelsTried,
              }
            : error instanceof NoEligibleModelError
              ? { candidates: error.candidates }
              : { category: "unclassified" };
        await prisma.runtimeEvent.create({
          data: {
            executionId: input.executionId,
            nodeId: input.nodeId,
            type: "model.routing_failed",
            payload: {
              nodeType: input.nodeType,
              localOnly:
                input.requirements.localOnly ?? resolveLocalOnly(),
              ...payload,
            },
          },
        });
        throw error;
      }
    },
  };
}

async function markNodeCompleted(
  executionId: string,
  nodeId: string,
  nodeType: NodeType,
  artifactId: string | null,
) {
  const changed = await prisma.node.updateMany({
    where: { id: nodeId, status: { not: NodeStatus.COMPLETED } },
    data: { status: NodeStatus.COMPLETED, finishedAt: new Date() },
  });

  if (changed.count > 0) {
    await prisma.runtimeEvent.create({
      data: {
        executionId,
        nodeId,
        type: "node.completed",
        payload: { nodeId, type: nodeType, artifactId },
      },
    });
  }
}

/**
 * Semantic retrieval is optional. When the provider has no embedding endpoint
 * or the call fails, the node continues with no vector context instead of
 * failing the whole build.
 */
async function resolvePromptEmbedding(input: {
  prompt: string;
  enabled: boolean;
  projectId: string;
  executionId: string;
  nodeId: string;
  nodeType: NodeType;
}): Promise<number[]> {
  if (!input.enabled) return [];

  const capabilities = getProviderCapabilitiesOrNull();
  if (!capabilities?.embeddings) {
    await prisma.runtimeEvent.create({
      data: {
        executionId: input.executionId,
        nodeId: input.nodeId,
        type: "embeddings.skipped",
        payload: {
          nodeType: input.nodeType,
          reason: capabilities
            ? "provider_without_embeddings"
            : "no_eligible_provider",
        },
      },
    });
    return [];
  }

  try {
    const { embedding, outcome, keyDigest } = await getEmbeddingsWithCache(
      input.prompt,
      { projectId: input.projectId },
    );
    await prisma.runtimeEvent.create({
      data: {
        executionId: input.executionId,
        nodeId: input.nodeId,
        type: "cache.lookup",
        payload: {
          nodeType: input.nodeType,
          namespace: "embedding",
          outcome,
          keyDigest,
        },
      },
    });
    return embedding;
  } catch (error) {
    await prisma.runtimeEvent.create({
      data: {
        executionId: input.executionId,
        nodeId: input.nodeId,
        type: "embeddings.skipped",
        payload: {
          nodeType: input.nodeType,
          reason: "embedding_failed",
          message: error instanceof Error ? error.message : "unknown",
        },
      },
    });
    return [];
  }
}

async function recordAgentTurnEvent(
  executionId: string,
  nodeId: string,
  nodeType: NodeType,
  event: AgentTurnEvent,
) {
  await prisma.runtimeEvent.create({
    data: {
      executionId,
      nodeId,
      type: event.type,
      payload: { nodeType, ...event.payload },
    },
  });
}

/**
 * Resolve and validate the effective configuration before any model call.
 * Provider resolution validates, so an invalid catalog fails at the boundary
 * rather than mid-turn.
 */
async function resolveAgentConfig(nodeType: NodeType): Promise<AgentConfig> {
  return agentConfigProvider.resolve({
    agentType: agentTypeForNode(nodeType),
  });
}

/**
 * Records the exact configuration a run used. The hash covers the prompt
 * content, so version + hash reproduce the instructions even if the catalog
 * later changes.
 */
async function recordAgentConfig(
  nodeId: string,
  config: AgentConfig,
): Promise<string> {
  const hash = hashAgentConfig(config);
  await prisma.node.update({
    where: { id: nodeId },
    data: { agentConfigVersion: config.version, agentConfigHash: hash },
  });
  return hash;
}

async function markNodeIncomplete(
  executionId: string,
  nodeId: string,
  nodeType: NodeType,
  reason: string,
  detail: Record<string, unknown>,
) {
  const changed = await prisma.node.updateMany({
    where: { id: nodeId, status: { not: NodeStatus.COMPLETED } },
    data: {
      status: NodeStatus.INCOMPLETE,
      failureReason: reason,
      finishedAt: new Date(),
    },
  });

  if (changed.count > 0) {
    await prisma.runtimeEvent.create({
      data: {
        executionId,
        nodeId,
        type: "node.budget_exhausted",
        payload: { nodeId, type: nodeType, reason, ...detail },
      },
    });
  }
}

async function pickedModel(projectId: string): Promise<string | undefined> {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { model: true },
  });
  return project?.model ?? undefined;
}

/** What the user connected beyond the built-in tools. */
async function extensionTools(
  projectId: string,
  userId: string,
): Promise<{ definitions: ToolDefinition[]; unavailable: string[] }> {
  const [github, calls] = await Promise.all([
    hasGitHubReadAccess(projectId, userId).catch(() => false),
    prisma.message.findMany({
      where: { projectId, role: "USER", content: { contains: "/" } },
      select: { content: true },
    }),
  ]);
  const { definitions, unavailable } = await catalogTools((skills) =>
    requestedSkills(skills, calls.map((message) => message.content)),
  );
  return {
    definitions: [...(github ? githubToolDefinitions : []), ...definitions],
    unavailable,
  };
}

const UseToolArgs = z.object({
  name: z.string().max(64),
  arguments: z.record(z.string(), z.unknown()).default({}),
});

/** A tool found by searching is recorded and checked as the tool it is. */
function unwrap(name: string, args: Record<string, unknown>): {
  name: string;
  args: Record<string, unknown>;
} | null {
  if (name !== USE_TOOL) return { name, args };
  const parsed = UseToolArgs.safeParse(args);
  // Only plug-in tools: the built-in ones have their own permissions.
  if (!parsed.success || !isMcpTool(parsed.data.name)) return null;
  return { name: parsed.data.name, args: parsed.data.arguments };
}

export async function executeNode(
  input: ExecuteNodeInput,
): Promise<ExecuteNodeResult> {
  const { projectId, executionId, nodeId, prompt, nodeConfig } = input;

  const result = {
    artifactId: null as string | null,
    incomplete: false,
    held: false,
    nodeType: nodeConfig.nodeType,
    workflowId: input.workflowId,
    executionId,
    projectId,
    userId: input.userId,
    prompt,
  };
  if (await mustHold(executionId)) {
    await parkNode(nodeId);
    return { ...result, held: true };
  }

  const read = new Set<string>();
  /** The user's notes, and whether this agent sees one for the first time. */
  async function takeNotes(): Promise<{ texts: string[]; hasNew: boolean }> {
    const notes = await steeringNotes(projectId);
    const fresh = notes.filter((note) => !read.has(note.id)).map((note) => note.id);
    if (fresh.length > 0) await markNotesRead(fresh, nodeConfig.nodeType);
    fresh.forEach((id) => read.add(id));
    return { texts: notes.map((note) => note.content), hasNew: fresh.length > 0 };
  }

  // Resolve and record configuration before any model call: an invalid
  // catalog fails before spending tokens, and the node is reproducible.
  const agentConfig = await resolveAgentConfig(nodeConfig.nodeType);
  const routingRequirements: RouteRequirements = {
    taskProfile: agentConfig.modelPolicy.taskProfile,
    needsTools: nodeConfig.outputMode === "tool_calls",
    needsJson: nodeConfig.outputMode === "structured_json",
    localOnly: resolveLocalOnly(),
    allowFallback: agentConfig.modelPolicy.allowFallback,
    // Read per agent, so that a switch applies from the next one on.
    preferredModelId: await pickedModel(projectId),
  };
  // Route before any DB transition or model call: an unroutable node fails
  // fast with an actionable configuration error.
  const initialRoute = routeModel(routingRequirements);
  const contextLimit = Math.min(
    resolveContextBudget(),
    initialRoute.maxPromptTokens,
  );

  let effectiveConfig = agentConfig;
  let availableTools: readonly ToolDefinition[] = tools;
  let unavailableServers: string[] = [];
  if (nodeConfig.outputMode === "tool_calls") {
    // Never offer a tool that cannot run here.
    if (!(await checksAvailable())) {
      availableTools = tools.filter((tool) => tool.function.name !== "run_check");
    }
    if (nodeConfig.usesFileTools) {
      const extra = await extensionTools(projectId, input.userId);
      availableTools = [...availableTools, ...extra.definitions];
      unavailableServers = extra.unavailable;
      effectiveConfig = {
        ...agentConfig,
        toolPolicy: {
          ...agentConfig.toolPolicy,
          eligibleTools: [
            ...agentConfig.toolPolicy.eligibleTools,
            ...extra.definitions.map((tool) => tool.function.name),
          ],
        },
      };
    }
  }

  // `execution.running` is emitted only on the CREATED -> RUNNING
  // transition, so an activity retry cannot duplicate it.
  const executionStarted = await markExecutionRunning(executionId);
  await markNodeRunning(executionId, nodeId, input.attempt);
  const agentConfigHash = await recordAgentConfig(nodeId, effectiveConfig);

  const runningEvents: Prisma.RuntimeEventCreateManyInput[] = [];
  if (executionStarted > 0) {
    runningEvents.push({
      executionId,
      type: "execution.running",
      payload: { executionId },
    });
  }
  runningEvents.push({
    executionId,
    nodeId,
    type: "node.running",
    payload: {
      nodeId,
      type: nodeConfig.nodeType,
      attempt: input.attempt ?? 1,
      agentConfigVersion: agentConfig.version,
      agentConfigHash,
    },
  });
  if (unavailableServers.length > 0) {
    runningEvents.push({
      executionId,
      nodeId,
      type: "mcp.unavailable",
      payload: { servers: unavailableServers },
    });
  }
  await prisma.runtimeEvent.createMany({ data: runningEvents });

  let artifactId: string | null = null;

  if (nodeConfig.outputMode === "structured_json") {
    const promptEmbedding = await resolvePromptEmbedding({
      prompt,
      enabled: nodeConfig.contextConfig.includeVectorSearch,
      projectId,
      executionId,
      nodeId,
      nodeType: nodeConfig.nodeType,
    });

    const contextMessages = await requestNodeContext(
      { projectId, executionId, nodeId },
      nodeConfig,
      prompt,
      {
        toolHistory: [],
        currentContext: {
          currentTask: prompt,
          iteration: 0,
          scratchpad: [],
          steering: (await takeNotes()).texts,
        },
        promptEmbedding,
      },
      contextLimit,
    );

    const modelAdapter = createModelAdapter({
      executionId,
      nodeId,
      nodeType: nodeConfig.nodeType,
      requirements: routingRequirements,
    });

    const outcome = await runAgentTurn({
      config: effectiveConfig,
      mode: "structured_json",
      messages: contextMessages.messages,
      model: modelAdapter,
      validateOutput: (content) =>
        cleanAndParseJSON(
          content,
          nodeConfig.outputArtifactType as ArtifactType,
        ),
      onEvent: (event) =>
        recordAgentTurnEvent(executionId, nodeId, nodeConfig.nodeType, event),
    });

    if (outcome.status !== "completed") {
      throw new Error(
        `${nodeConfig.nodeType} structured turn did not complete`,
      );
    }

    const parsedContent = outcome.output;

    const existing = await prisma.artifact.findUnique({ where: { nodeId } });
    if (existing) {
      artifactId = existing.id;
    } else if (nodeConfig.outputArtifactType && parsedContent) {
      const artifact = await createArtifact({
        projectId,
        workflowId: input.workflowId,
        executionId,
        nodeId,
        type: nodeConfig.outputArtifactType,
        producedBy: nodeConfig.nodeType,
        content: parsedContent,
        validationStatus: "VALID",
      });
      artifactId = artifact.id;
    }

    await markNodeCompleted(executionId, nodeId, nodeConfig.nodeType, artifactId);
  } else {
    const budget = resolveNodeBudget(nodeConfig.outputMode);
    const maxIterations = nodeConfig.maxIterations || budget.maxIterations;
    const wallClockMs = nodeConfig.wallClockMs ?? budget.wallClockMs;

    const promptEmbedding = await resolvePromptEmbedding({
      prompt,
      enabled: nodeConfig.contextConfig.includeVectorSearch,
      projectId,
      executionId,
      nodeId,
      nodeType: nodeConfig.nodeType,
    });

    const resumeFrom = await loadTurnProgress(nodeId);
    if (resumeFrom) {
      await prisma.runtimeEvent.create({
        data: {
          executionId,
          nodeId,
          type: "node.turns_restored",
          payload: {
            nodeType: nodeConfig.nodeType,
            iterations: resumeFrom.iterations,
            attempt: input.attempt ?? 1,
          },
        },
      });
    }

    const outcome = await runAgentTurn({
      config: effectiveConfig,
      mode: "tool_calls",
      messages: [],
      resumeFrom,
      saveTurn: (turn) => saveTurn(nodeId, turn),
      shouldHold: () => mustHold(executionId),
      tools: availableTools,
      maxIterations,
      wallClockMs,
      model: createModelAdapter({
        executionId,
        nodeId,
        nodeType: nodeConfig.nodeType,
        requirements: routingRequirements,
      }),
      nextMessages: async ({ toolHistory, iteration, scratchpad, notice }) =>
        (
          await requestNodeContext(
            { projectId, executionId, nodeId },
            nodeConfig,
            prompt,
            {
              toolHistory,
              currentContext: {
                currentTask: prompt,
                iteration,
                scratchpad,
                notice,
                steering: (await takeNotes()).texts,
              },
              promptEmbedding,
            },
            contextLimit,
          )
        ).messages,
      toolRunner: {
        execute: async ({ name, arguments: args, iteration }) => {
          if (name === "mark_complete") {
            if ((await takeNotes()).hasNew) {
              return {
                content:
                  "Not finished: the user just added something. It is at the end of " +
                  "your instructions. Take care of it, then call mark_complete again.",
              };
            }
            const result = await executeToolWithAudit(
              "mark_complete",
              args,
              projectId,
              input.userId,
              executionId,
              nodeId,
              iteration,
            );
            if (result.audit.status === "error") {
              return { content: result.content };
            }
            await handleToolCompletion(executionId, nodeId, {
              tool: "mark_complete",
              audit: { ...result.audit, completesTurn: true },
              iteration,
            });
            return { content: "completed", completesTurn: true };
          }

          const call = unwrap(name, args);
          if (!call) {
            return { content: "Error: use_tool needs the name of a tool find_tools found" };
          }
          const toolResult = await executeToolWithAudit(
            call.name,
            call.args,
            projectId,
            input.userId,
            executionId,
            nodeId,
            iteration,
          );
          await handleToolCompletion(executionId, nodeId, {
            tool: call.name,
            audit: toolResult.audit,
            iteration,
          });
          return { content: toolResult.content };
        },
      },
      onEvent: (event) =>
        recordAgentTurnEvent(executionId, nodeId, nodeConfig.nodeType, event),
    });

    if (outcome.status === "held") {
      await parkNode(nodeId);
      return { ...result, held: true };
    }

    if (outcome.status === "incomplete") {
      await clearTurns(nodeId);
      // Work was produced but the budget bound it. That is neither success
      // nor failure: report it honestly and keep the work.
      await markNodeIncomplete(
        executionId,
        nodeId,
        nodeConfig.nodeType,
        `Stopped on budget after ${outcome.iterations} iterations (${Math.round(
          outcome.elapsedMs / 1000,
        )}s) without mark_complete`,
        {
          iterations: outcome.iterations,
          maxIterations,
          elapsedMs: outcome.elapsedMs,
          wallClockMs,
          reason: outcome.reason,
        },
      );
      return { ...result, incomplete: true };
    }

    if (outcome.status !== "completed") {
      throw new Error(
        `${nodeConfig.nodeType} stopped without calling mark_complete`,
      );
    }

    await markNodeCompleted(executionId, nodeId, nodeConfig.nodeType, null);
    await clearTurns(nodeId);
  }

  return { ...result, artifactId };
}