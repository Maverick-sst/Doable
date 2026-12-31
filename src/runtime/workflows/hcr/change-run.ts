import { ArtifactType, ExecutionStatus, NodeType, WorkflowType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  ChangePlanSchema,
  ExecutionPlanSchema,
  type ChangePlan,
} from "@/src/cognition/types/artifact-validators";
import type { NodeConfig } from "@/src/cognition/types/node-config";
import { currentCriteria } from "@/src/runtime/acceptance";
import { readWorkspaceSnapshot } from "@/src/runtime/workspace";

/**
 * Changing an app that is already built.
 *
 * A change is an HCR workflow that starts at CHANGE_PLANNER. Its plan decides
 * which engineers run and which existing files they may touch, and that holds
 * for every resumed attempt because it hangs off the workflow.
 */

const SOURCE_BUDGET_CHARS = 100_000;
const MAX_FILE_CHARS = 20_000;
const SKIPPED_SOURCE =
  /(^|\/)(package-lock\.json|bun\.lockb?|yarn\.lock|pnpm-lock\.yaml|\.env(\..+)?)$|\.(png|jpe?g|gif|webp|ico|woff2?|ttf|pdf|zip)$/i;

/** True once a build of this project has finished, so a prompt is a change. */
export async function hasFinishedBuild(projectId: string): Promise<boolean> {
  const finished = await prisma.execution.count({
    where: {
      status: ExecutionStatus.COMPLETED,
      workflow: { projectId, type: WorkflowType.HCR },
    },
  });
  return finished > 0;
}

async function isChangeWorkflow(workflowId: string): Promise<boolean> {
  const planners = await prisma.node.count({
    where: { type: NodeType.CHANGE_PLANNER, execution: { workflowId } },
  });
  return planners > 0;
}

async function loadChangePlan(workflowId: string): Promise<ChangePlan | null> {
  const artifact = await prisma.artifact.findFirst({
    where: { workflowId, type: ArtifactType.CHANGE_PLAN },
    orderBy: { version: "desc" },
    select: { content: true },
  });
  const plan = ChangePlanSchema.safeParse(artifact?.content);
  return plan.success ? plan.data : null;
}

/** The nodes that run after `finished`, skipping engineers without a task. */
export function changeSuccessors(finished: NodeType, plan: ChangePlan): NodeType[] {
  const engineers = [
    ...(plan.frontendTasks.length > 0 ? [NodeType.FRONTEND_ENG] : []),
    ...(plan.backendTasks.length > 0 ? [NodeType.BACKEND_ENG] : []),
  ];
  if (finished === NodeType.CHANGE_PLANNER) {
    return plan.sharedTasks.length > 0 ? [NodeType.SCAFFOLD] : engineers;
  }
  return finished === NodeType.SCAFFOLD ? engineers : [];
}

/** An app without a server needs no backend engineer to find that out. */
async function firstBuildSuccessors(
  workflowId: string,
  finished: NodeType,
): Promise<NodeType[] | null> {
  if (finished !== NodeType.SCAFFOLD) return null;
  const artifact = await prisma.artifact.findFirst({
    where: { workflowId, type: ArtifactType.EXECUTION_PLAN },
    orderBy: { version: "desc" },
    select: { content: true },
  });
  const plan = ExecutionPlanSchema.safeParse(artifact?.content);
  return plan.success && plan.data.backendTasks.length === 0 ? [NodeType.FRONTEND_ENG] : null;
}

/** The successors the plan asks for, or null to run the whole graph. */
export async function findPlannedSuccessors(
  workflowId: string,
  finished: NodeType,
): Promise<NodeType[] | null> {
  if (!(await isChangeWorkflow(workflowId))) {
    return firstBuildSuccessors(workflowId, finished);
  }
  const plan = await loadChangePlan(workflowId);
  if (!plan) throw new Error("The change plan is missing");
  return changeSuccessors(finished, plan);
}

async function describeSource(projectId: string): Promise<string> {
  let left = SOURCE_BUDGET_CHARS;
  const parts: string[] = [];
  const omitted: string[] = [];
  for (const file of await readWorkspaceSnapshot(projectId)) {
    const text = file.content.toString("utf8");
    if (
      SKIPPED_SOURCE.test(file.path) ||
      text.includes("\u0000") ||
      text.length > Math.min(left, MAX_FILE_CHARS)
    ) {
      omitted.push(file.path);
      continue;
    }
    left -= text.length;
    parts.push(`--- ${file.path}\n${text}`);
  }
  if (omitted.length > 0) {
    parts.push(`--- Other files, contents not shown\n${omitted.join("\n")}`);
  }
  return parts.join("\n\n");
}

const TASK_LISTS: Partial<Record<NodeType, string>> = {
  [NodeType.SCAFFOLD]: "sharedTasks",
  [NodeType.FRONTEND_ENG]: "frontendTasks",
  [NodeType.BACKEND_ENG]: "backendTasks",
};

/**
 * Adapts a node to a change workflow. Engineers keep their role but work from
 * the change plan, because the execution plan describes work already done.
 */
export async function adaptNodeForChange(input: {
  projectId: string;
  workflowId: string;
  prompt: string;
  nodeConfig: NodeConfig;
}): Promise<{ prompt: string; nodeConfig: NodeConfig }> {
  const { nodeConfig } = input;
  if (!(await isChangeWorkflow(input.workflowId))) {
    return { prompt: input.prompt, nodeConfig };
  }

  if (nodeConfig.nodeType === NodeType.CHANGE_PLANNER) {
    const criteria = (await currentCriteria(input.projectId))
      .map((item) => `- [${item.priority}] ${item.feature}: ${item.criterion}`)
      .join("\n");
    return {
      nodeConfig,
      prompt:
        `## Requested change\n${input.prompt}\n\n` +
        `## Current acceptance criteria\n${criteria || "(none)"}\n\n` +
        `## Current source\n${await describeSource(input.projectId)}`,
    };
  }

  const consumedArtifactTypes = [
    ArtifactType.CHANGE_PLAN,
    ArtifactType.ARCHITECTURE_SPEC,
  ];
  return {
    nodeConfig: {
      ...nodeConfig,
      consumedArtifactTypes,
      contextConfig: { ...nodeConfig.contextConfig, consumedArtifactTypes },
    },
    prompt:
      `## Requested change\n${input.prompt}\n\n` +
      `The app is already built. The CHANGE_PLAN replaces the execution plan: do ` +
      `only its ${TASK_LISTS[nodeConfig.nodeType] ?? "tasks"}. Read each file ` +
      `before you edit it, change only the lines the task needs, and leave ` +
      `everything else as it is. Existing files the plan does not name are ` +
      `read-only.`,
  };
}

/**
 * Why a change run may not alter an existing file, or null when it may. A
 * prompt asks for restraint; this makes unrelated files impossible to break.
 */
export async function changeScopeViolation(
  executionId: string,
  projectId: string,
  path: string,
): Promise<string | null> {
  const execution = await prisma.execution.findUnique({
    where: { id: executionId },
    select: { workflowId: true, workflow: { select: { createdAt: true } } },
  });
  if (!execution || !(await isChangeWorkflow(execution.workflowId))) return null;

  const plan = await loadChangePlan(execution.workflowId);
  const planned = [
    ...(plan?.sharedTasks ?? []),
    ...(plan?.frontendTasks ?? []),
    ...(plan?.backendTasks ?? []),
  ].flatMap((task) => [
    ...task.filesToCreate,
    ...task.filesToModify,
    ...task.filesToDelete,
  ]);
  if (planned.includes(path)) return null;

  // Files this change added are its own to edit.
  const file = await prisma.file.findFirst({
    where: { projectId, path },
    select: { createdAt: true },
  });
  if (!file || file.createdAt >= execution.workflow.createdAt) return null;
  return (
    `Error: ${path} is not part of this change, so it is read-only. ` +
    `Finish the planned work without it.`
  );
}
