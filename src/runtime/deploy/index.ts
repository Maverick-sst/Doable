import { DeploymentStatus, Prisma, type Deployment } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import {
  browserProblems,
  captureBrowserEvidence,
} from "@/src/runtime/verification/evidence";
import {
  latestPassingReport,
  snapshotHash,
} from "@/src/runtime/verification";
import { readWorkspaceSnapshot } from "@/src/runtime/workspace";
import {
  DeployConfigSchema,
  planDeployment,
  StageRecordSchema,
  type DeployConfig,
  type DeployStage,
  type StageRecord,
} from "./config";
import * as target from "./local-target";

export const DEPLOY_TARGET = "local";
const KEPT_RELEASES = 3;
const STAGE_OUTPUT_CHARS = 8_000;
const DELETED_POLL_MS = 1_000;
/** Older than the workflow may run, so nothing can still be working on it. */
const STALE_MS = 3 * 60 * 60 * 1000;

export class DeployNotAllowedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeployNotAllowedError";
  }
}

export function deployConfig(deployment: Deployment): DeployConfig {
  return DeployConfigSchema.parse(deployment.config);
}

export function deployStages(deployment: Pick<Deployment, "stages">): StageRecord[] {
  return z.array(StageRecordSchema).catch([]).parse(deployment.stages);
}

export async function liveDeployment(projectId: string): Promise<Deployment | null> {
  return prisma.deployment.findFirst({
    where: { projectId, status: DeploymentStatus.LIVE },
  });
}

export interface DeployOverview {
  /** The snapshot a deployment would ship now. */
  candidate: { snapshotHash: string; blocker: string | null };
  live: Deployment | null;
  deployments: (Deployment & { canRestore: boolean })[];
}

export async function deployOverview(projectId: string): Promise<DeployOverview> {
  const [files, live, deployments, unavailable] = await Promise.all([
    readWorkspaceSnapshot(projectId).catch(() => []),
    liveDeployment(projectId),
    prisma.deployment.findMany({
      where: { projectId },
      orderBy: { createdAt: "desc" },
      take: 10,
    }),
    target.deployBlocker(),
  ]);
  const hash = snapshotHash(files);
  const passed = await latestPassingReport(projectId, hash);
  return {
    candidate: {
      snapshotHash: hash,
      blocker:
        unavailable ??
        (planDeployment(files) === null
          ? "The app has no start script or static build to serve"
          : passed
            ? null
            : "This version has not passed verification yet"),
    },
    live,
    deployments: deployments.map((item) => ({
      ...item,
      canRestore:
        isRestorable(item) &&
        item.releaseId !== live?.releaseId &&
        target.hasRelease(projectId, item.releaseId),
    })),
  };
}

function isRestorable(deployment: Deployment): boolean {
  return (
    deployment.status === DeploymentStatus.SUPERSEDED ||
    deployment.status === DeploymentStatus.STOPPED
  );
}

async function createDeployment(
  data: Omit<Prisma.DeploymentUncheckedCreateInput, "target" | "stages" | "activeKey">,
): Promise<Deployment> {
  const stale = await prisma.deployment.findFirst({
    where: {
      projectId: data.projectId,
      status: DeploymentStatus.RUNNING,
      createdAt: { lt: new Date(Date.now() - STALE_MS) },
    },
    select: { id: true },
  });
  if (stale) await failDeployment(stale.id, "The deployment was interrupted");
  try {
    return await prisma.deployment.create({
      data: {
        ...data,
        target: DEPLOY_TARGET,
        stages: [],
        activeKey: data.projectId,
      },
    });
  } catch (error) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === "P2002"
    ) {
      throw new DeployNotAllowedError("A deployment is already running");
    }
    throw error;
  }
}

/**
 * Records the user's approval of one exact snapshot. What they saw, what was
 * verified and what is on disk must all be the same bytes.
 */
export async function approveDeployment(
  projectId: string,
  approvedHash: string,
): Promise<Deployment> {
  const { candidate } = await deployOverview(projectId);
  if (candidate.snapshotHash !== approvedHash) {
    throw new DeployNotAllowedError(
      "The app changed after you opened this page. Review it and deploy again",
    );
  }
  if (candidate.blocker) throw new DeployNotAllowedError(candidate.blocker);
  const config = planDeployment(await readWorkspaceSnapshot(projectId));
  if (!config) throw new DeployNotAllowedError("There is nothing to serve");

  const id = crypto.randomUUID();
  return createDeployment({
    id,
    releaseId: id,
    projectId,
    snapshotHash: approvedHash,
    config,
  });
}

/** Brings back a release that was live before, without building it again. */
export async function approveRollback(
  projectId: string,
  deploymentId: string,
): Promise<Deployment> {
  const { deployments } = await deployOverview(projectId);
  const previous = deployments.find((item) => item.id === deploymentId);
  if (!previous?.canRestore) {
    throw new DeployNotAllowedError("That version can no longer be restored");
  }
  return createDeployment({
    projectId,
    releaseId: previous.releaseId,
    snapshotHash: previous.snapshotHash,
    config: deployConfig(previous),
  });
}

interface StageResult {
  ok: boolean;
  output: string;
  skipped?: boolean;
}

type StageRunner = (
  deployment: Deployment,
  config: DeployConfig,
  /** Fires when the project is deleted. */
  signal: AbortSignal,
) => Promise<StageResult>;

const RUNNERS: Record<DeployStage, StageRunner> = {
  async source(deployment) {
    if (deployment.releaseId !== deployment.id) return reused();
    const files = await readWorkspaceSnapshot(deployment.projectId);
    if (snapshotHash(files) !== deployment.snapshotHash) {
      return { ok: false, output: "The source changed after it was approved" };
    }
    await target.saveSource(deployment.projectId, deployment.releaseId, files);
    return { ok: true, output: `${files.length} files, ${deployment.snapshotHash}` };
  },
  async build(deployment, config, signal) {
    if (deployment.releaseId !== deployment.id) return reused();
    return target.buildRelease(deployment.projectId, deployment.releaseId, config, signal);
  },
  async provision(deployment) {
    const url = await target.provision(deployment.projectId);
    await prisma.deployment.update({ where: { id: deployment.id }, data: { url } });
    return { ok: true, output: `Address ${url}` };
  },
  async deploy(deployment, config) {
    await target.startRelease(deployment.projectId, deployment.releaseId, config);
    return { ok: true, output: `$ ${config.start}` };
  },
  async verify(deployment, config) {
    return target.checkRelease(
      deployment.projectId,
      deployment.releaseId,
      config,
      async (url) => {
        const evidence = await captureBrowserEvidence({
          projectId: deployment.projectId,
          runId: deployment.id,
          previewUrl: url,
        });
        if (evidence.probeError) {
          return [`The browser check could not run: ${evidence.probeError}`];
        }
        return browserProblems(evidence);
      },
    );
  },
  publish,
};

function reused(): StageResult {
  return { ok: true, skipped: true, output: "Reusing the earlier release" };
}

async function publish(
  deployment: Deployment,
  config: DeployConfig,
): Promise<StageResult> {
  const { id, projectId, releaseId, url } = deployment;
  if (!url) return { ok: false, output: "The app has no address" };
  await target.pointTo(projectId, releaseId);
  const problem = await target.checkAddress(url, config);
  if (problem) {
    await restoreLink(projectId);
    return { ok: false, output: problem };
  }
  await prisma.$transaction([
    prisma.deployment.updateMany({
      where: { projectId, status: DeploymentStatus.LIVE, id: { not: id } },
      data: { status: DeploymentStatus.SUPERSEDED },
    }),
    prisma.deployment.update({
      where: { id },
      data: {
        status: DeploymentStatus.LIVE,
        activeKey: null,
        finishedAt: new Date(),
        failureReason: null,
        faultOwner: null,
      },
    }),
  ]);
  const recent = await prisma.deployment.findMany({
    where: {
      projectId,
      status: { in: [DeploymentStatus.SUPERSEDED, DeploymentStatus.STOPPED] },
    },
    orderBy: { finishedAt: "desc" },
    select: { releaseId: true },
  });
  const keep = [...new Set([releaseId, ...recent.map((item) => item.releaseId)])];
  await target.retireReleases(projectId, releaseId, keep.slice(0, KEPT_RELEASES));
  return { ok: true, output: `Live at ${url}` };
}

/** Points the address back at whatever the database says is live. */
async function restoreLink(projectId: string): Promise<void> {
  const live = await liveDeployment(projectId);
  await target.pointTo(projectId, live?.releaseId ?? null);
}

/** A deployment, and what it needs to be cleaned up when its row is gone. */
export interface DeploymentRef {
  deploymentId: string;
  /** Missing in workflows that an older version started. */
  projectId?: string;
  releaseId?: string;
}

/**
 * Removes what was deployed when the project no longer exists.
 *
 * Deleting a project happens in the app, while the worker may be starting
 * something. The row goes first and the cleanup follows, and the worker looks
 * for the row after everything it starts. So whoever is last sees the other's
 * work, and nothing is left running.
 */
export async function removeIfDeleted(ref: DeploymentRef): Promise<boolean> {
  const { projectId, releaseId } = ref;
  if (!projectId) return false;
  if ((await prisma.project.count({ where: { id: projectId } })) > 0) return false;
  await target.removeAll(projectId, releaseId ? [releaseId] : []);
  return true;
}

/**
 * Runs one stage and records its log. Safe to repeat after a crash: every
 * stage starts from what the previous one left on disk.
 */
export async function runDeployStage(
  ref: DeploymentRef,
  stage: DeployStage,
): Promise<{ ok: boolean }> {
  const deployment = await prisma.deployment.findUnique({
    where: { id: ref.deploymentId },
  });
  if (!deployment) {
    await removeIfDeleted(ref);
    return { ok: false };
  }
  const { projectId, releaseId } = deployment;
  const found = { deploymentId: deployment.id, projectId, releaseId };
  const deleted = new AbortController();
  // A build in a folder that is gone can hang until its time is up.
  const watch = setInterval(() => {
    prisma.project.count({ where: { id: projectId } }).then(
      (count) => count === 0 && deleted.abort(),
      () => undefined,
    );
  }, DELETED_POLL_MS);
  let result: { ok: boolean };
  try {
    result = await runStage(deployment, stage, deleted.signal);
  } catch (error) {
    // Recording a stage fails too once the row is gone.
    if (await removeIfDeleted(found)) return { ok: false };
    throw error;
  } finally {
    clearInterval(watch);
  }
  return (await removeIfDeleted(found)) ? { ok: false } : result;
}

async function runStage(
  deployment: Deployment,
  stage: DeployStage,
  signal: AbortSignal,
): Promise<{ ok: boolean }> {
  if (deployment.status === DeploymentStatus.LIVE && stage === "publish") {
    return { ok: true };
  }
  if (deployment.status !== DeploymentStatus.RUNNING) return { ok: false };

  const done = deployStages(deployment).filter((item) => item.status !== "running");
  const started = Date.now();
  const save = async (
    status: StageRecord["status"],
    output: string,
  ): Promise<void> => {
    const entry: StageRecord = {
      name: stage,
      status,
      output: output.slice(-STAGE_OUTPUT_CHARS),
      startedAt: new Date(started).toISOString(),
      durationMs: Date.now() - started,
    };
    await prisma.deployment.update({
      where: { id: deployment.id },
      data: { stages: [...done, entry] },
    });
  };

  await save("running", "");
  const result = await RUNNERS[stage](deployment, deployConfig(deployment), signal);
  await save(result.skipped ? "skipped" : result.ok ? "passed" : "failed", result.output);
  return { ok: result.ok };
}

/** Ends an attempt. The version that was live before stays live. */
export async function failDeployment(
  deploymentId: string,
  fallbackReason: string,
): Promise<void> {
  const deployment = await prisma.deployment.findUnique({
    where: { id: deploymentId },
  });
  if (deployment?.status !== DeploymentStatus.RUNNING) return;
  await restoreLink(deployment.projectId);
  await target.stopRelease(deployment.releaseId);
  await prisma.deployment.update({
    where: { id: deploymentId },
    data: {
      status: DeploymentStatus.FAILED,
      activeKey: null,
      finishedAt: new Date(),
      failureReason: deployment.failureReason ?? fallbackReason,
      stages: deployStages(deployment).map((item) =>
        item.status === "running" ? { ...item, status: "failed" } : item,
      ),
    },
  });
}

export async function stopDeployment(projectId: string): Promise<void> {
  const running = await prisma.deployment.count({
    where: { projectId, status: DeploymentStatus.RUNNING },
  });
  if (running > 0) {
    throw new DeployNotAllowedError("Wait for the running deployment to finish");
  }
  await target.pointTo(projectId, null);
  await target.stopAll(projectId);
  await prisma.deployment.updateMany({
    where: { projectId, status: DeploymentStatus.LIVE },
    data: { status: DeploymentStatus.STOPPED },
  });
}

/** Starts live apps again after a reboot, which clears the user's services. */
export async function restoreLiveDeployments(): Promise<number> {
  const live = await prisma.deployment.findMany({
    where: { status: DeploymentStatus.LIVE, target: DEPLOY_TARGET },
  });
  let restored = 0;
  for (const deployment of live) {
    const { projectId, releaseId } = deployment;
    if (!target.hasRelease(projectId, releaseId)) continue;
    if (await target.isServing(projectId, releaseId)) continue;
    await target.provision(projectId);
    await target.startRelease(projectId, releaseId, deployConfig(deployment));
    if (await removeIfDeleted({ deploymentId: deployment.id, projectId, releaseId })) continue;
    restored += 1;
  }
  return restored;
}

export { removeAll as removeDeployments } from "./local-target";
