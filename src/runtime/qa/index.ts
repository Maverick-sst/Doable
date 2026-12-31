import {
  NodeStatus,
  NodeType,
  WorkflowStatus,
  WorkflowType,
  type AcceptanceCriterion,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AGENT_REGISTRY } from "@/src/cognition/agent-registry";
import { executeNode } from "@/src/cognition/node-executor";
import {
  criterionLabel,
  judgeCriteria,
  listCriteria,
  resetCriteria,
  type AcceptanceVerdict,
} from "@/src/runtime/acceptance";
import { finishSideExecution } from "@/src/runtime/state/transitions";
import { closeQaSession, openQaSession } from "./session";

const QA_MIN_TURNS = 30;
const QA_TURNS_PER_CRITERION = 8;
const QA_MAX_TURNS = 150;
const QA_WALL_CLOCK_MS = 25 * 60 * 1000;

export interface QaResult extends AcceptanceVerdict {
  executionId: string | null;
}

function qaPrompt(criteria: AcceptanceCriterion[]): string {
  const list = criteria
    .map(
      (item) =>
        `${criterionLabel(item)} [${item.priority}] ${item.feature}: ${item.criterion}`,
    )
    .join("\n");
  return `The app is running. Check every acceptance criterion below in the browser and record one result for each. Start by opening "/".\n\n${list}`;
}

/**
 * Checks the running app against the approved PRD. QA sees the criteria and
 * the browser, never the source or the engineers' claims. Returns null when
 * the project has no criteria.
 */
export async function runQa(input: {
  projectId: string;
  userId: string;
  reportId: string;
  snapshotHash: string;
  previewUrl: string;
}): Promise<QaResult | null> {
  const criteria = await resetCriteria(input.projectId);
  if (criteria.length === 0) return null;

  const workflow = await prisma.workflow.create({
    data: {
      projectId: input.projectId,
      type: WorkflowType.VERIFICATION,
      status: WorkflowStatus.RUNNING,
    },
  });
  const execution = await prisma.execution.create({
    data: { workflowId: workflow.id },
  });
  const node = await prisma.node.create({
    data: {
      executionId: execution.id,
      type: NodeType.QA,
      status: NodeStatus.CREATED,
      order: 1,
    },
  });
  const identity = { workflowId: workflow.id, executionId: execution.id };

  let problem: string | null = null;
  try {
    const nodeConfig = AGENT_REGISTRY[NodeType.QA];
    if (!nodeConfig) throw new Error("QA is not registered");
    await openQaSession(execution.id, input);
    const result = await executeNode({
      projectId: input.projectId,
      userId: input.userId,
      ...identity,
      nodeId: node.id,
      prompt: qaPrompt(criteria),
      nodeConfig: {
        ...nodeConfig,
        maxIterations: Math.min(
          QA_MAX_TURNS,
          Math.max(QA_MIN_TURNS, criteria.length * QA_TURNS_PER_CRITERION),
        ),
        wallClockMs: QA_WALL_CLOCK_MS,
      },
      attempt: 1,
    });
    if (result.incomplete) problem = "QA stopped on its budget";
    await finishSideExecution({
      ...identity,
      outcome: result.incomplete ? "PARTIAL" : "COMPLETED",
    });
  } catch {
    problem = "QA could not finish";
    await finishSideExecution({ ...identity, nodeId: node.id, outcome: "FAILED" });
  } finally {
    await closeQaSession(execution.id);
  }

  // Judge what was recorded, even when QA stopped early: a failure it saw is
  // still a failure.
  const verdict = judgeCriteria(await listCriteria(input.projectId));
  return {
    ...verdict,
    output: problem ? `${problem}. ${verdict.output}` : verdict.output,
    executionId: execution.id,
  };
}
