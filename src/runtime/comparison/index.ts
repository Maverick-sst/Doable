/** Two projects that did the same work, measured the same way. */
import { VerificationStatus, WorkflowType, type Project } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { listCriteria } from "@/src/runtime/acceptance";
import { evidenceScreenshot } from "@/src/runtime/timeline/build";
import { busyMs, usageOf } from "./build";

export interface ComparedRun {
  projectId: string;
  name: string;
  /** What was picked, or what answered when nothing was. */
  model: string | null;
  status: string;
  paused: boolean;
  checking: boolean;
  failureReason: string | null;
  workMs: number;
  tokens: number;
  costUsd: number | null;
  criteria: { passing: number; total: number };
  check: string | null;
  files: number;
  lines: number;
  screenshotUrl: string | null;
}

async function measure(project: Project, since: Date): Promise<ComparedRun> {
  const projectId = project.id;
  const recent = { gte: since };
  const [executions, reports, usage, criteria, files] = await Promise.all([
    prisma.execution.findMany({
      where: {
        createdAt: recent,
        startedAt: { not: null },
        workflow: { projectId, type: { not: WorkflowType.DISCOVERY } },
      },
      select: {
        startedAt: true,
        finishedAt: true,
        workflow: { select: { status: true, type: true } },
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.verificationReport.findMany({
      where: { projectId, createdAt: recent },
      orderBy: { createdAt: "asc" },
      select: { status: true, evidence: true, createdAt: true, updatedAt: true },
    }),
    prisma.runtimeEvent.findMany({
      where: {
        type: "model.usage",
        createdAt: recent,
        execution: { workflow: { projectId } },
      },
      select: { payload: true },
    }),
    listCriteria(projectId),
    prisma.file.findMany({ where: { projectId }, select: { content: true } }),
  ]);
  const now = new Date();
  const last = reports.at(-1);
  const checking = last?.status === VerificationStatus.RUNNING;
  const used = usageOf(usage.map((event) => event.payload));
  return {
    projectId,
    name: project.name,
    model: project.model ?? (used.models.join(", ") || null),
    status: project.status,
    paused:
      executions.findLast((item) => item.workflow.type === WorkflowType.HCR)?.workflow.status ===
      "PAUSED",
    checking,
    failureReason: project.failureReason,
    workMs: busyMs([
      ...executions.map((item) => ({ from: item.startedAt ?? now, to: item.finishedAt ?? now })),
      ...reports.map((item) => ({
        from: item.createdAt,
        to: item.status === VerificationStatus.RUNNING ? now : item.updatedAt,
      })),
    ]),
    tokens: used.tokens,
    costUsd: used.costUsd,
    criteria: {
      passing: criteria.filter((item) => item.status === "PASSING").length,
      total: criteria.length,
    },
    check: last?.status ?? null,
    files: files.length,
    lines: files.reduce((sum, file) => sum + file.content.split("\n").length, 0),
    screenshotUrl: evidenceScreenshot(last?.evidence),
  };
}

/** The original and its copy; only what happened since they parted counts. */
export async function compareBranch(
  branchId: string,
  userId: string,
): Promise<[ComparedRun, ComparedRun] | null> {
  const branch = await prisma.project.findFirst({
    where: { id: branchId, userId },
    include: { branchedFrom: true },
  });
  if (!branch?.branchedFrom || branch.branchedFrom.userId !== userId) return null;
  return Promise.all([
    measure(branch.branchedFrom, branch.createdAt),
    measure(branch, branch.createdAt),
  ]);
}
