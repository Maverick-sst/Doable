import { prisma } from "@/lib/prisma";
import { NodeType, WorkflowType } from "@prisma/client";
import { deployStages } from "@/src/runtime/deploy";
import { buildTimeline, type TimelineItem } from "./build";

export type { TimelineItem } from "./build";

/** Enough for dozens of changes; the oldest runs drop off first. */
const MAX_NODES = 200;
const MAX_REPORTS = 40;
const MAX_DEPLOYMENTS = 20;

/** Everything that happened in a project, oldest first. */
export async function projectTimeline(projectId: string): Promise<TimelineItem[]> {
  const [messages, plans, nodes, reports, deployments] = await Promise.all([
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
      where: {
        type: { not: NodeType.DISCOVERY },
        execution: {
          workflow: { projectId, type: { not: WorkflowType.DISCOVERY } },
        },
      },
      orderBy: { createdAt: "desc" },
      take: MAX_NODES,
      select: {
        id: true,
        type: true,
        status: true,
        failureReason: true,
        createdAt: true,
        startedAt: true,
        finishedAt: true,
        toolCalls: {
          orderBy: { createdAt: "asc" },
          select: {
            id: true,
            tool: true,
            subject: true,
            status: true,
            result: true,
          },
        },
      },
    }),
    prisma.verificationReport.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      take: MAX_REPORTS,
      select: {
        id: true,
        status: true,
        attempt: true,
        steps: true,
        evidence: true,
        createdAt: true,
      },
    }),
    prisma.deployment.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      take: MAX_DEPLOYMENTS,
    }),
  ]);

  return buildTimeline({
    messages,
    plan: plans[0] ?? null,
    nodes,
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
