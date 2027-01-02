import { existsSync } from "node:fs";
import {
  mkdir,
  readdir,
  readlink,
  rename,
  rm,
  symlink,
} from "node:fs/promises";
import path from "node:path";
import {
  baseArgs,
  bwrapPath,
  forwardSocket,
  isolatedArgs,
  limitProperties,
  LocalSandboxAdapter,
  run,
  serveCommand,
} from "@/src/runtime/sandbox/local";
import { intFromEnv } from "@/src/runtime/sandbox";
import { stageSnapshot } from "@/src/runtime/verification/staging";
import {
  getDeploymentRoot,
  type WorkspaceSnapshotFile,
} from "@/src/runtime/workspace";
import type { DeployConfig } from "./config";
import { assignPort, releasePorts } from "./ports";

/**
 * Runs deployed apps on this machine. Each release is its own sandbox, kept
 * alive by the user's systemd, so an app outlives the worker that deployed it.
 * A gateway owns the project's address and follows the `current` link:
 * publishing and rolling back are one atomic rename.
 *
 *   <root>/current            -> releases/<id>
 *   <root>/releases/<id>/     source, workspace, home, tmp, live (its socket)
 *   <root>/data               kept between releases, /data in the app
 */

const COMMAND_TIMEOUT_MS = 30_000;
const HEALTH_POLL_MS = 400;
const LOG_LINES = "60";
const STOP_GRACE_SECONDS = 5;

export class DeployTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DeployTargetError";
  }
}

const sandbox = new LocalSandboxAdapter();

function releaseDir(projectId: string, releaseId: string): string {
  return path.join(getDeploymentRoot(projectId), "releases", releaseId);
}

function appUnit(releaseId: string): string {
  return `doable-app-${releaseId}.service`;
}

function gatewayUnit(projectId: string): string {
  return `doable-gateway-${projectId}.service`;
}

async function systemctl(...args: string[]): Promise<{ ok: boolean; output: string }> {
  const result = await run("systemctl", ["--user", ...args], {
    timeoutMs: COMMAND_TIMEOUT_MS,
  });
  return { ok: result.code === 0, output: result.output.trim() };
}

async function startUnit(unit: string, args: string[]): Promise<void> {
  await systemctl("stop", unit);
  const result = await run(
    "systemd-run",
    [
      "--user", "--quiet", "--collect", `--unit=${unit}`,
      "-p", "Restart=always",
      // Slow enough that a crashing app never trips systemd's start limit.
      "-p", "RestartSec=3",
      // An app that is only just starting does not notice that it has to stop.
      "-p", `TimeoutStopSec=${STOP_GRACE_SECONDS}`,
      ...limitProperties(),
      "--",
      bwrapPath(),
      // systemd expands $NAME in arguments; the app's shell must do that.
      ...args.map((arg) => arg.replaceAll("$", "$$$$")),
    ],
    { timeoutMs: COMMAND_TIMEOUT_MS },
  );
  if (result.code !== 0) {
    throw new DeployTargetError(
      `Could not start ${unit}: ${result.output.trim().slice(-500)}`,
    );
  }
}

/** Null when apps can be deployed here, otherwise the reason they cannot. */
export async function deployBlocker(): Promise<string | null> {
  const { available, reason } = await sandbox.available();
  if (!available) return reason ?? "The local sandbox is not available";
  const manager = await systemctl("show-environment");
  return manager.ok ? null : "Deploying needs systemd user services";
}

export function hasRelease(projectId: string, releaseId: string): boolean {
  return existsSync(path.join(releaseDir(projectId, releaseId), "workspace"));
}

/** Keeps the exact approved source next to what is built from it. */
export async function saveSource(
  projectId: string,
  releaseId: string,
  files: WorkspaceSnapshotFile[],
): Promise<void> {
  const directory = path.join(releaseDir(projectId, releaseId), "source");
  await rm(directory, { recursive: true, force: true });
  await mkdir(directory, { recursive: true });
  await stageSnapshot(files, directory);
}

export async function buildRelease(
  projectId: string,
  releaseId: string,
  config: DeployConfig,
  signal?: AbortSignal,
): Promise<{ ok: boolean; output: string }> {
  const directory = releaseDir(projectId, releaseId);
  for (const name of ["workspace", "home", "tmp", "preview"]) {
    await rm(path.join(directory, name), { recursive: true, force: true });
  }
  const handle = await sandbox.create({
    runId: releaseId,
    sourceDir: path.join(directory, "source"),
    stateDir: directory,
  });
  const log: string[] = [];
  // Production installs would skip the build tools.
  const buildEnv = { ...config.env };
  delete buildEnv.NODE_ENV;
  try {
    for (const command of [config.install, config.build]) {
      if (!command) continue;
      const result = await handle.exec(command, {
        timeoutMs: intFromEnv("SANDBOX_BUILD_TIMEOUT_MS", 600_000),
        env: buildEnv,
        signal,
      });
      log.push(`$ ${command}\n${result.output.trim()}`);
      if (result.exitCode !== 0) {
        log.push(result.timedOut ? "Timed out" : `Exit ${result.exitCode}`);
        return { ok: false, output: log.join("\n") };
      }
    }
    return { ok: true, output: log.join("\n") };
  } finally {
    await handle.destroy();
  }
}

/** Creates what outlives a release: data, a fixed address and its gateway. */
export async function provision(projectId: string): Promise<string> {
  const root = getDeploymentRoot(projectId);
  await mkdir(path.join(root, "data"), { recursive: true });
  const port = await assignPort(projectId);
  if (port === null) throw new DeployTargetError("No free port for the app's address");

  const unit = gatewayUnit(projectId);
  if (!(await systemctl("is-active", unit)).ok) {
    await startUnit(unit, [
      ...baseArgs(),
      "--share-net",
      "--ro-bind", root, "/deployment",
      "--", "node", "/opt/doable/gateway.mjs", String(port),
    ]);
  }
  return `http://127.0.0.1:${port}/`;
}

export async function startRelease(
  projectId: string,
  releaseId: string,
  config: DeployConfig,
): Promise<void> {
  const directory = releaseDir(projectId, releaseId);
  const live = path.join(directory, "live");
  await rm(live, { recursive: true, force: true });
  await mkdir(live, { recursive: true });
  await startUnit(
    appUnit(releaseId),
    isolatedArgs({
      stateDir: directory,
      previewDir: live,
      dataDir: path.join(getDeploymentRoot(projectId), "data"),
      env: { ...config.env, PORT: String(config.port) },
      inner: serveCommand({ command: config.start, port: config.port }),
    }),
  );
}

export async function stopRelease(releaseId: string): Promise<void> {
  await systemctl("stop", appUnit(releaseId));
}

async function releaseLog(releaseId: string): Promise<string> {
  const id = (await systemctl("show", "-P", "InvocationID", appUnit(releaseId))).output;
  const result = await run(
    "journalctl",
    [
      "--user", "--quiet", "--no-pager", "-o", "cat", "-n", LOG_LINES,
      "-u", appUnit(releaseId), ...(id ? [`_SYSTEMD_INVOCATION_ID=${id}`] : []),
    ],
    { timeoutMs: COMMAND_TIMEOUT_MS },
  );
  return result.code === 0 ? result.output.trim() : "";
}

async function waitUntilHealthy(
  url: string,
  timeoutMs: number,
  crashed: () => Promise<boolean>,
): Promise<string | null> {
  const deadline = Date.now() + timeoutMs;
  let last = "no answer";
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(5_000),
      });
      if (response.status < 500) return null;
      last = `HTTP ${response.status}`;
    } catch {
      last = "no answer";
    }
    if (await crashed()) return "The app exited instead of serving";
    await new Promise((resolve) => setTimeout(resolve, HEALTH_POLL_MS));
  }
  return `The app did not become healthy: ${last}`;
}

function healthTimeout(): number {
  return intFromEnv("DEPLOY_HEALTH_TIMEOUT_MS", 60_000);
}

/** Checks a release that no user can reach yet. */
export async function checkRelease(
  projectId: string,
  releaseId: string,
  config: DeployConfig,
  inspect: (url: string) => Promise<string[]>,
): Promise<{ ok: boolean; output: string }> {
  const forward = await forwardSocket(
    path.join(releaseDir(projectId, releaseId), "live", "preview.sock"),
  );
  const url = new URL(config.healthPath, forward.url).toString();
  try {
    const unhealthy = await waitUntilHealthy(url, healthTimeout(), async () => {
      const restarts = await systemctl("show", "-P", "NRestarts", appUnit(releaseId));
      const state = await systemctl("show", "-P", "SubState", appUnit(releaseId));
      return Number(restarts.output) > 0 || state.output !== "running";
    });
    const problems = unhealthy ? [unhealthy] : await inspect(url);
    if (problems.length === 0) return { ok: true, output: "The app answers" };
    return {
      ok: false,
      output: `${problems.join("\n")}\n\nApp log:\n${await releaseLog(releaseId)}`,
    };
  } finally {
    forward.close();
  }
}

export async function currentRelease(projectId: string): Promise<string | null> {
  const link = path.join(getDeploymentRoot(projectId), "current");
  return readlink(link).then((target) => path.basename(target), () => null);
}

/** Atomically decides which release the address serves; null for none. */
export async function pointTo(
  projectId: string,
  releaseId: string | null,
): Promise<void> {
  const root = getDeploymentRoot(projectId);
  const link = path.join(root, "current");
  if (releaseId === null) {
    await rm(link, { force: true });
    return;
  }
  const next = path.join(root, "next");
  await rm(next, { force: true });
  await symlink(path.join("releases", releaseId), next);
  await rename(next, link);
}

/** Null when the public address serves the app. */
export async function checkAddress(
  url: string,
  config: DeployConfig,
): Promise<string | null> {
  return waitUntilHealthy(
    new URL(config.healthPath, url).toString(),
    healthTimeout(),
    async () => false,
  );
}

async function listReleases(projectId: string): Promise<string[]> {
  return readdir(path.join(getDeploymentRoot(projectId), "releases")).catch(() => []);
}

/** Stops every other release and deletes those not worth rolling back to. */
export async function retireReleases(
  projectId: string,
  liveId: string,
  keep: string[],
): Promise<void> {
  for (const releaseId of await listReleases(projectId)) {
    if (releaseId === liveId) continue;
    await stopRelease(releaseId);
    if (!keep.includes(releaseId)) {
      await rm(releaseDir(projectId, releaseId), { recursive: true, force: true });
    }
  }
}

export async function isServing(
  projectId: string,
  releaseId: string,
): Promise<boolean> {
  const states = await systemctl("is-active", appUnit(releaseId), gatewayUnit(projectId));
  return states.output === "active\nactive";
}

export async function stopAll(
  projectId: string,
  releaseIds: string[] = [],
): Promise<void> {
  const releases = new Set([...releaseIds, ...(await listReleases(projectId))]);
  for (const releaseId of releases) await stopRelease(releaseId);
  await systemctl("stop", gatewayUnit(projectId));
}

/**
 * Stops the project's apps and deletes its releases and stored data. Name the
 * releases that may be running although their folder is already gone.
 */
export async function removeAll(
  projectId: string,
  releaseIds: string[] = [],
): Promise<void> {
  const root = getDeploymentRoot(projectId);
  if (!existsSync(root) && releaseIds.length === 0) return;
  await stopAll(projectId, releaseIds);
  await releasePorts(projectId);
  // A build that is still running can add files while this deletes them.
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
