import type { LLmMessage } from "@/src/shared/types";
import type { ChatResult } from "@/src/providers";
import { estimateUsageCost } from "@/src/providers/cost";
import {
  AgentTurnOutputError,
  type AgentToolHistoryEntry,
  type AgentTurnOutcome,
  type RunAgentTurnInput,
} from "./types";

/** A mis-shaped structured reply is retried, then reported as a failure. */
const MAX_STRUCTURED_ATTEMPTS = 3;

async function emitUsage(
  input: RunAgentTurnInput,
  response: ChatResult,
  latencyMs: number,
): Promise<void> {
  const cost = estimateUsageCost(response.usage);
  await input.onEvent?.({
    type: "model.usage",
    payload: {
      provider: response.provider,
      model: response.model,
      promptTokens: response.usage?.promptTokens ?? null,
      completionTokens: response.usage?.completionTokens ?? null,
      totalTokens: response.usage?.totalTokens ?? null,
      cachedPromptTokens: response.usage?.cachedPromptTokens ?? null,
      promptCacheSource:
        response.usage?.cachedPromptTokens !== undefined
          ? "provider"
          : "unsupported",
      latencyMs,
      usageSource: response.usage ? "provider" : "unavailable",
      estimatedCostUsd: cost.totalCostUsd,
      costSource: cost.configured ? "configured_flat_rate" : "unconfigured",
    },
  });
}

/**
 * Structured-output turn: model → schema validation → retry with the error,
 * bounded at three attempts. No tools, no partial success; the caller decides
 * what to persist once the output is valid.
 */
async function runStructuredTurn(
  input: RunAgentTurnInput,
  startedAt: number,
): Promise<AgentTurnOutcome> {
  if (!input.validateOutput) {
    throw new Error("structured_json turn requires a validateOutput adapter");
  }
  const now = input.now ?? Date.now;
  const messages: LLmMessage[] = [...input.messages];
  let failures = 0;

  while (failures < MAX_STRUCTURED_ATTEMPTS) {
    const callStarted = now();
    const response = await input.model.call({
      messages,
      tools: [],
      responseFormat: "json",
    });
    await emitUsage(input, response, now() - callStarted);

    const content = response.content ?? "";
    try {
      if (!content.trim()) throw new Error("LLM returned an empty response");
      const output = input.validateOutput(content);
      return {
        status: "completed",
        output,
        iterations: failures + 1,
        elapsedMs: now() - startedAt,
        toolHistory: [],
      };
    } catch (error) {
      failures++;
      if (failures >= MAX_STRUCTURED_ATTEMPTS) {
        throw new AgentTurnOutputError(
          "structured_json",
          MAX_STRUCTURED_ATTEMPTS,
          error instanceof Error ? error.message : String(error),
        );
      }
      // Show the model its own answer, so it corrects it rather than
      // starting over and introducing different mistakes.
      if (content.trim()) messages.push({ role: "assistant", content });
      messages.push({
        role: "user",
        content: `Your previous response was not valid JSON or did not match the required schema. Error: ${
          error instanceof Error ? error.message : String(error)
        }. Return ONLY the valid JSON object with no surrounding text.`,
      });
    }
  }

  // The loop either returns or throws; this guards future edits.
  throw new AgentTurnOutputError(
    "structured_json",
    MAX_STRUCTURED_ATTEMPTS,
    "no output",
  );
}

function parseToolArguments(raw: string): Record<string, string> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return null;
    }
    return parsed as Record<string, string>;
  } catch {
    return null;
  }
}

function shortLog(content: string): string {
  return content.length > 100 ? `${content.substring(0, 100)}...` : content;
}

interface PendingToolCall {
  id: string;
  name: string;
  arguments: string;
}

/**
 * Calls in the last saved turn that have no result. The process died before
 * finishing them; the tool layer's idempotency key makes a repeat safe.
 */
function unansweredCalls(history: AgentToolHistoryEntry[]): PendingToolCall[] {
  const last = history.findLastIndex((entry) => entry.role === "assistant");
  const turn = history[last];
  if (!turn || turn.role !== "assistant") return [];
  const answered = new Set(
    history
      .slice(last + 1)
      .map((entry) => (entry.role === "tool" ? entry.tool_call_id : null)),
  );
  return ((turn.tool_calls ?? []) as {
    id: string;
    function: { name: string; arguments: string };
  }[])
    .filter((call) => !answered.has(call.id))
    .map((call) => ({ id: call.id, ...call.function }));
}

/** Rebuilds the short step log from saved results. */
function scratchpadFrom(history: AgentToolHistoryEntry[]): string[] {
  const steps: string[] = [];
  const names = new Map<string, string>();
  let iteration = 0;
  for (const entry of history) {
    if (entry.role === "assistant") {
      iteration++;
      for (const call of (entry.tool_calls ?? []) as {
        id: string;
        function: { name: string };
      }[]) {
        names.set(call.id, call.function.name);
      }
    } else {
      const name = names.get(entry.tool_call_id) ?? "tool";
      steps.push(`[${iteration}]: ${name}() -> ${shortLog(entry.content)}`);
    }
  }
  return steps;
}

/**
 * Tool turn: model → tool authorization → execution → persistence hooks →
 * continue. The model only ever sees tools the configuration allows, and an
 * unlisted call is denied even if the model emits it anyway.
 */
async function runToolTurn(
  input: RunAgentTurnInput,
  now: () => number,
  startedAt: number,
): Promise<AgentTurnOutcome> {
  const maxIterations = Math.max(1, input.maxIterations ?? 1);
  const wallClockMs = input.wallClockMs ?? Number.POSITIVE_INFINITY;
  const eligible = new Set(input.config.toolPolicy.eligibleTools);
  const allowedTools = (input.tools ?? []).filter((tool) =>
    eligible.has(tool.function.name),
  );
  const toolHistory: AgentToolHistoryEntry[] = [
    ...(input.resumeFrom?.toolHistory ?? []),
  ];
  const scratchpad = scratchpadFrom(toolHistory);
  let iterations = input.resumeFrom?.iterations ?? 0;

  const settle = () => ({
    iterations,
    elapsedMs: now() - startedAt,
    toolHistory,
  });

  async function save(): Promise<void> {
    const start = toolHistory.findLastIndex(
      (entry) => entry.role === "assistant",
    );
    await input.saveTurn?.({
      iteration: iterations,
      entries: toolHistory.slice(start),
      elapsedMs: now() - startedAt,
    });
  }

  async function answer(call: PendingToolCall, content: string): Promise<void> {
    toolHistory.push({ role: "tool", content, tool_call_id: call.id });
    await save();
  }

  /** Runs the calls in order; true when one of them completed the turn. */
  async function runCalls(calls: PendingToolCall[]): Promise<boolean> {
    for (const toolCall of calls) {
      if (!eligible.has(toolCall.name)) {
        // Authorization is server-side: a model cannot widen its own policy.
        await input.onEvent?.({
          type: "tool.denied",
          payload: {
            tool: toolCall.name,
            iteration: iterations,
            reason: "not_eligible",
          },
        });
        await answer(
          toolCall,
          `Error: tool "${toolCall.name}" is not permitted for this agent`,
        );
        continue;
      }

      const args = parseToolArguments(toolCall.arguments);
      if (!args) {
        await answer(toolCall, "Error: tool arguments were not valid JSON");
        continue;
      }

      await input.onEvent?.({
        type: "tool.called",
        payload: { tool: toolCall.name, iteration: iterations },
      });

      if (!input.toolRunner) {
        throw new Error("tool_calls turn requires a toolRunner adapter");
      }
      const result = await input.toolRunner.execute({
        name: toolCall.name,
        arguments: args,
        iteration: iterations,
      });
      scratchpad.push(
        `[${iterations}]: ${toolCall.name}() -> ${shortLog(result.content)}`,
      );

      if (result.completesTurn) {
        // Left unsaved on purpose: after a crash here the call is still
        // unanswered, so the next attempt repeats it and completes.
        toolHistory.push({
          role: "tool",
          content: result.content,
          tool_call_id: toolCall.id,
        });
        return true;
      }
      await answer(toolCall, result.content);
    }
    return false;
  }

  const hold = async (): Promise<boolean> => (await input.shouldHold?.()) ?? false;

  if (await runCalls(unansweredCalls(toolHistory))) {
    return { status: "completed", output: null, ...settle() };
  }

  while (iterations < maxIterations) {
    if (now() - startedAt >= wallClockMs) {
      return { status: "incomplete", reason: "wall_clock", ...settle() };
    }
    if (await hold()) return { status: "held", ...settle() };
    iterations++;

    const messages = input.nextMessages
      ? await input.nextMessages({ toolHistory, iteration: iterations, scratchpad })
      : input.messages;

    const callStarted = now();
    const response = await input.model.call({ messages, tools: allowedTools });
    await emitUsage(input, response, now() - callStarted);

    if (!response.content && response.toolCalls.length === 0) {
      return { status: "stopped", ...settle() };
    }

    toolHistory.push({
      role: "assistant",
      content: response.content,
      tool_calls: response.toolCalls.map((call) => ({
        id: call.id,
        type: "function" as const,
        function: { name: call.name, arguments: call.arguments },
      })),
    });

    // Not saved: a retry should ask again rather than replay the stop.
    if (response.toolCalls.length === 0) {
      return { status: "stopped", ...settle() };
    }

    await save();
    if (await hold()) return { status: "held", ...settle() };
    if (await runCalls(response.toolCalls)) {
      return { status: "completed", output: null, ...settle() };
    }
  }

  return { status: "incomplete", reason: "iterations", ...settle() };
}

/**
 * The single reusable agent turn. Callers supply adapters; the turn owns
 * output validation, tool authorization, iteration/wall-clock bounds, and the
 * continue/ask/finish decision. Trusted identity is never an input here — it
 * is injected by the adapters that execute model and tool calls.
 */
export async function runAgentTurn(
  input: RunAgentTurnInput,
): Promise<AgentTurnOutcome> {
  const now = input.now ?? Date.now;
  // Time spent before a crash still counts against the wall-clock budget.
  const startedAt = now() - (input.resumeFrom?.elapsedMs ?? 0);

  return input.mode === "structured_json"
    ? runStructuredTurn(input, startedAt)
    : runToolTurn(input, now, startedAt);
}
