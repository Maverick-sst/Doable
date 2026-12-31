import { prisma } from "@/lib/prisma";
import { NodeStatus, NodeType, WorkflowType, type Prisma } from "@prisma/client";
import { deployStages } from "@/src/runtime/deploy";
import { listReportSummaries } from "@/src/runtime/verification/summaries";
import { buildTimeline, toSteps, type TimelineItem, type TimelineStep } from "./build";

export type { TimelineItem } from "./build";

/** Enough for dozens of changes; the oldest runs drop off first. */
const MAX_NODES = 200;
const MAX_REPORTS = 40;
const MAX_DEPLOYMENTS = 20;
/** While an agent works, only these are on screen. */
const LATEST_STEPS = 5;

/** Ends an agent's work; shown as its note and not as a step. */
const CLOSING_TOOL = "mark_complete";
const STEP_SELECT = { id: true, tool: true, subject: true, status: true, result: true } as const;

/** Every step of one agent, oldest first. Null when it is not in this project. */
export async function agentSteps(
  projectId: string,
  nodeId: string,
): Promise<TimelineStep[] | null> {
  const node = await prisma.node.findFirst({
    where: { id: nodeId, execution: { workflow: { projectId } } },
    select: { id: true },
  });
  if (!node) return null;
  return toSteps(
    await prisma.toolCall.findMany({
      where: { nodeId, tool: { not: CLOSING_TOOL } },
      orderBy: { createdAt: "asc" },
      select: STEP_SELECT,
    }),
  );
}

/** Everything that happened in a project, oldest first. */
export async function projectTimeline(projectId: string): Promise<TimelineItem[]> {
  const execution: Prisma.ExecutionWhereInput = {
    workflow: { projectId, type: { not: WorkflowType.DISCOVERY } },
  };
  const agent: Prisma.NodeWhereInput = { type: { not: NodeType.DISCOVERY }, execution };
  const [messages, plans, nodes, counts, closing, working, reports, deployments] =
    await Promise.all([
      prisma.message.findMany({
        where: { projectId },
        orderBy: { createdAt: "asc" },
        select: {
          id: true,
          role: true,
          content: true,
          phase: true,
          steer: true,
          readBy: true,
          summary: true,
          createdAt: true,
        },
      }),
      prisma.artifact.findMany({
        where: { projectId, type: "DISCOVERY_REQUIREMENT" },
        orderBy: { version: "desc" },
        take: 1,
        select: { id: true, content: true, createdAt: true },
      }),
      prisma.node.findMany({
        where: agent,
        orderBy: { createdAt: "desc" },
        take: MAX_NODES,
        select: {
          id: true,
          type: true,
          status: true,
          failureReason: true,
          createdAt: true,
          startedAt: true,
        },
      }),
      prisma.toolCall.groupBy({
        by: ["nodeId"],
        where: { execution, tool: { not: CLOSING_TOOL } },
        _count: { _all: true },
      }),
      // Newest first, so that the first summary of an agent is the one kept.
      prisma.toolCall.findMany({
        where: { execution, tool: CLOSING_TOOL, status: "SUCCEEDED" },
        orderBy: { createdAt: "desc" },
        select: { nodeId: true, subject: true },
      }),
      prisma.node.findMany({
        where: { ...agent, status: NodeStatus.RUNNING },
        select: {
          id: true,
          toolCalls: {
            where: { tool: { not: CLOSING_TOOL } },
            orderBy: { createdAt: "desc" },
            take: LATEST_STEPS,
            select: STEP_SELECT,
          },
        },
      }),
      listReportSummaries(projectId, MAX_REPORTS),
      prisma.deployment.findMany({
        where: { projectId },
        orderBy: { createdAt: "desc" },
        take: MAX_DEPLOYMENTS,
      }),
    ]);

  const stepCounts = new Map(counts.map((item) => [item.nodeId, item._count._all]));
  const notes = new Map(closing.map((item) => [item.nodeId, item.subject]));
  const latest = new Map(working.map((item) => [item.id, item.toolCalls.reverse()]));
  return buildTimeline({
    messages,
    plan: plans[0] ?? null,
    nodes: nodes.map((node) => ({
      ...node,
      note: notes.get(node.id) ?? null,
      stepCount: stepCounts.get(node.id) ?? 0,
      latestCalls: latest.get(node.id) ?? [],
    })),
    reports,
    deployments: deployments.map((item) => ({
      id: item.id,
      status: item.status,
      url: item.url,
      failureReason: item.failureReason,
      isRestore: item.releaseId !== item.id,
      stages: deployStages(item).map(({ name, status }) => ({ name, status })),
      createdAt: item.createdAt,
    })),
  });
}
