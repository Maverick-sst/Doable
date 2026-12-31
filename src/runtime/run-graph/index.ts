import { NodeType, WorkflowType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { buildRunGraph, type RunGraph } from "./build";

export type { GraphNode, ModelCall, RunGraph } from "./build";

const MAX_RUNS = 30;
const DEFAULT_TEMPORAL_UI = "http://127.0.0.1:8080";
const PROBE_MS = 600;

export interface RunSummary {
  id: string;
  isChange: boolean;
  attempt: number;
  status: string;
  at: string;
}

export interface RunView {
  runs: RunSummary[];
  /** Null when the project has not been built, or the run is not its own. */
  run: (RunSummary & RunGraph) | null;
  temporal: { url: string; reachable: boolean } | null;
}

/** Temporal's own page for one workflow. */
export function temporalWorkflowUrl(workflowId: string): string {
  const base = (process.env.TEMPORAL_UI_URL ?? DEFAULT_TEMPORAL_UI).replace(/\/+$/, "");
  const namespace = process.env.TEMPORAL_NAMESPACE ?? "default";
  return `${base}/namespaces/${encodeURIComponent(namespace)}/workflows/${encodeURIComponent(workflowId)}`;
}

async function answers(url: string): Promise<boolean> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(PROBE_MS) });
    await response.body?.cancel();
    return response.ok;
  } catch {
    return false;
  }
}

/**
 * One build or change, with the checks, repairs and deployments that followed
 * it, up to the next one. The latest unless `runId` names another.
 */
export async function projectRunView(projectId: string, runId?: string): Promise<RunView> {
  const executions = await prisma.execution.findMany({
    where: { workflow: { projectId, type: WorkflowType.HCR } },
    orderBy: { createdAt: "desc" },
    take: MAX_RUNS,
    select: {
      id: true,
      attempt: true,
      status: true,
      createdAt: true,
      temporalWorkflowId: true,
      nodes: { where: { type: NodeType.CHANGE_PLANNER }, select: { id: true } },
    },
  });
  const runs = executions.map((item) => ({
    id: item.id,
    isChange: item.nodes.length > 0,
    attempt: item.attempt,
    status: item.status,
    at: item.createdAt.toISOString(),
  }));
  const index = runId ? runs.findIndex((item) => item.id === runId) : 0;
  const execution = executions[index];
  if (!execution) return { runs, run: null, temporal: null };

  const createdAt = { gte: execution.createdAt, lt: executions[index - 1]?.createdAt };
  const [nodes, reports, deployments] = await Promise.all([
    prisma.node.findMany({
      where: {
        type: { not: NodeType.DISCOVERY },
        OR: [
          { executionId: execution.id },
          {
            createdAt,
            execution: {
              workflow: { projectId, type: { notIn: [WorkflowType.HCR, WorkflowType.DISCOVERY] } },
            },
          },
        ],
      },
      select: {
        id: true,
        type: true,
        status: true,
        failureReason: true,
        agentConfigVersion: true,
        createdAt: true,
        startedAt: true,
        finishedAt: true,
        toolCalls: {
          orderBy: { startedAt: "asc" },
          select: {
            id: true,
            tool: true,
            subject: true,
            status: true,
            startedAt: true,
            finishedAt: true,
          },
        },
        artifacts: { select: { type: true, version: true } },
        events: {
          where: { type: { in: ["model.usage", "context.assembled"] } },
          orderBy: { createdAt: "asc" },
          select: { type: true, payload: true, createdAt: true },
        },
      },
    }),
    prisma.verificationReport.findMany({
      where: { projectId, createdAt },
      select: { id: true, status: true, createdAt: true, updatedAt: true, durationMs: true },
    }),
    prisma.deployment.findMany({
      where: { projectId, createdAt },
      select: {
        id: true,
        status: true,
        failureReason: true,
        createdAt: true,
        finishedAt: true,
      },
    }),
  ]);

  const graph = buildRunGraph({
    active: ["CREATED", "RUNNING"].includes(execution.status),
    isChange: runs[index].isChange,
    nodes,
    reports,
    deployments,
  });
  const url = execution.temporalWorkflowId
    ? temporalWorkflowUrl(execution.temporalWorkflowId)
    : null;
  return {
    runs,
    run: { ...runs[index], ...graph },
    temporal: url ? { url, reachable: await answers(new URL(url).origin) } : null,
  };
}
