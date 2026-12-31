import { rm } from "node:fs/promises";
import {
  intFromEnv,
  planVerification,
  selectSandbox,
  shellQuote,
  type SandboxHandle,
} from "@/src/runtime/sandbox";
import { stageSnapshot } from "@/src/runtime/verification/staging";
import {
  checksum,
  readWorkspaceSnapshot,
  type WorkspaceSnapshotFile,
} from "@/src/runtime/workspace";

export const PROJECT_CHECKS = ["install", "build", "test"] as const;
export type ProjectCheck = (typeof PROJECT_CHECKS)[number];

const IDLE_TTL_MS = 10 * 60 * 1000;
const CHECK_TIMEOUT_MS = 5 * 60 * 1000;
const RESULT_TAIL_CHARS = 8_000;
const REMOVE_BATCH = 200;

interface Session {
  handle: SandboxHandle;
  /** Paths copied in last time, so files deleted since can be removed. */
  files: Set<string>;
  installedPackage: string | null;
  timer: ReturnType<typeof setTimeout> | null;
}

/** One sandbox per run. The two engineers share it and take turns. */
const sessions = new Map<string, Promise<Session>>();
const queues = new Map<string, Promise<unknown>>();

async function openSession(
  runId: string,
  snapshot: WorkspaceSnapshotFile[],
): Promise<Session> {
  const { adapter, reason } = await selectSandbox();
  if (!adapter) throw new Error(reason);
  const staging = await stageSnapshot(snapshot);
  try {
    return {
      handle: await adapter.create({ runId, sourceDir: staging }),
      files: new Set(snapshot.map((file) => file.path)),
      installedPackage: null,
      timer: null,
    };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}

async function syncSession(
  session: Session,
  snapshot: WorkspaceSnapshotFile[],
): Promise<void> {
  const current = new Set(snapshot.map((file) => file.path));
  const removed = [...session.files].filter((file) => !current.has(file));
  for (let i = 0; i < removed.length; i += REMOVE_BATCH) {
    const batch = removed.slice(i, i + REMOVE_BATCH).map(shellQuote).join(" ");
    await session.handle.exec(`rm -f -- ${batch}`, { timeoutMs: 30_000 });
  }
  const staging = await stageSnapshot(snapshot);
  try {
    await session.handle.copyIn(staging);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  session.files = current;
}

function report(
  check: ProjectCheck,
  command: string,
  result: { exitCode: number; output: string; timedOut: boolean },
): string {
  const verdict = result.timedOut
    ? "TIMED OUT"
    : result.exitCode === 0
      ? "PASSED"
      : `FAILED (exit ${result.exitCode})`;
  const output = result.output.trim();
  const tail =
    output.length > RESULT_TAIL_CHARS
      ? `…${output.slice(-RESULT_TAIL_CHARS)}`
      : output;
  return `${check}: ${verdict}\n$ ${command}\n${tail || "(no output)"}`;
}

async function runCheck(
  projectId: string,
  runId: string,
  check: ProjectCheck,
): Promise<string> {
  const snapshot = await readWorkspaceSnapshot(projectId);
  const packageFile = snapshot.find((file) => file.path === "package.json");
  if (!packageFile) return "Error: package.json does not exist yet";
  let pkg: { scripts?: Record<string, string>; packageManager?: string };
  try {
    pkg = JSON.parse(packageFile.content.toString("utf8")) as typeof pkg;
  } catch {
    return "Error: package.json is not valid JSON";
  }
  const plan = planVerification(pkg, snapshot.map((file) => file.path));
  const command = plan[check];
  if (!command) return `Error: package.json has no "${check}" script`;

  const existing = sessions.get(runId);
  const opening = existing ?? openSession(runId, snapshot);
  if (!existing) sessions.set(runId, opening);
  let session: Session;
  try {
    session = await opening;
  } catch (error) {
    sessions.delete(runId);
    throw error;
  }
  if (session.timer) clearTimeout(session.timer);
  try {
    if (existing) await syncSession(session, snapshot);

    const timeoutMs = intFromEnv("SANDBOX_CHECK_TIMEOUT_MS", CHECK_TIMEOUT_MS);
    const packageHash = checksum(packageFile.content);
    if (check === "install" || session.installedPackage !== packageHash) {
      const install = await session.handle.exec(plan.install, { timeoutMs });
      session.installedPackage = install.exitCode === 0 ? packageHash : null;
      if (check === "install" || install.exitCode !== 0) {
        return report("install", plan.install, install);
      }
    }
    return report(check, command, await session.handle.exec(command, { timeoutMs }));
  } finally {
    session.timer = setTimeout(() => {
      void releaseCheckSandbox(runId);
    }, IDLE_TTL_MS);
    session.timer.unref?.();
  }
}

export async function checksAvailable(): Promise<boolean> {
  return (await selectSandbox()).adapter !== null;
}

/**
 * Runs one of the project's own scripts for an agent and returns what a
 * developer would see. The agent names a check, never a command.
 */
export async function runProjectCheck(input: {
  projectId: string;
  runId: string;
  check: ProjectCheck;
}): Promise<string> {
  const turn = (queues.get(input.runId) ?? Promise.resolve()).then(() =>
    runCheck(input.projectId, input.runId, input.check),
  );
  queues.set(input.runId, turn.catch(() => undefined));
  return turn;
}

/** Destroys the run's sandbox. Safe to call when it never had one. */
export async function releaseCheckSandbox(runId: string): Promise<void> {
  await queues.get(runId);
  const opening = sessions.get(runId);
  sessions.delete(runId);
  queues.delete(runId);
  const session = await opening?.catch(() => null);
  if (session?.timer) clearTimeout(session.timer);
  await session?.handle.destroy();
}
