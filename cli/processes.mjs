// @ts-check
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync, renameSync, rmSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { writePrivate } from "./config.mjs";
import { CliError } from "./ui.mjs";

/** @typedef {{ pid: number, started: string }} ProcessId */
/** @typedef {Record<string, string | undefined>} Environment */
/**
 * @typedef {{
 *   supervisor: ProcessId, ready: boolean, url: string, services: "docker" | "local",
 *   project: string, containers: string[], processes: Record<string, ProcessId>,
 * }} RunState
 */

const STOP_TIMEOUT_MS = 15_000;
const POLL_MS = 150;
const TAIL_LINES = 12;
const OUTPUT_LIMIT = 200_000;

/** Commands that are running now, so that an interrupt can end them too. */
const running = new Set();

/** @param {string} name @param {string} [searchPath] */
export function findExecutable(name, searchPath = process.env.PATH ?? "") {
  for (const folder of searchPath.split(path.delimiter)) {
    const file = path.join(folder || ".", name);
    if (folder && existsSync(file)) return file;
  }
  return null;
}

/**
 * Runs a command to its end. The output is returned, never printed.
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd?: string, env?: Environment, timeoutMs?: number, toFile?: string,
 *   onOutput?: (text: string) => void }} [options]
 * @returns {Promise<{ code: number, output: string }>}
 */
export function run(command, args, options = {}) {
  return new Promise((resolve) => {
    const file = options.toFile ? openSync(options.toFile, "wx", 0o600) : undefined;
    const child = spawn(command, args, {
      cwd: options.cwd,
      env: /** @type {NodeJS.ProcessEnv} */ (options.env ?? process.env),
      stdio: ["ignore", file ?? "pipe", "pipe"],
      timeout: options.timeoutMs,
      killSignal: "SIGKILL",
    });
    running.add(child);
    let output = "";
    const collect = (/** @type {Buffer} */ chunk) => {
      const text = chunk.toString();
      output = (output + text).slice(-OUTPUT_LIMIT);
      options.onOutput?.(text);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    const finish = (/** @type {number} */ code) => {
      if (!running.delete(child)) return;
      if (file !== undefined) closeSync(file);
      resolve({ code, output });
    };
    child.on("error", (error) => {
      output += error.message;
      finish(127);
    });
    child.on("close", (code) => finish(code ?? 1));
  });
}

export function killRunningCommands() {
  for (const child of running) child.kill("SIGTERM");
}

/** @param {string} text */
export function tail(text) {
  return text.trimEnd().split("\n").slice(-TAIL_LINES).join("\n");
}

/**
 * @param {string} what
 * @param {Parameters<typeof run>} command
 */
export async function runOrFail(what, ...command) {
  const result = await run(...command);
  if (result.code !== 0) throw new CliError(`${what} failed.\n${tail(result.output)}`);
  return result.output;
}

/**
 * When a process started. With its number it names one process: numbers are
 * reused, and we must never stop somebody else's.
 * @param {number} pid
 * @returns {Promise<string | null>}
 */
function startTime(pid) {
  return new Promise((resolve) => {
    const env = { ...process.env, LC_ALL: "C", TZ: "UTC" };
    execFile("ps", ["-o", "lstart=,stat=", "-p", String(pid)], { env }, (error, stdout) => {
      const [, started, stat] = /^(.*\S)\s+(\S+)$/.exec(stdout.trim()) ?? [];
      resolve(error || !started || stat.startsWith("Z") ? null : started);
    });
  });
}

/** @param {number} pid @returns {Promise<ProcessId>} */
export async function identify(pid) {
  const started = await startTime(pid);
  if (!started) throw new CliError(`Process ${pid} ended right after it started.`);
  return { pid, started };
}

/** @param {ProcessId} id */
export async function isAlive(id) {
  return (await startTime(id.pid)) === id.started;
}

/** @param {ProcessId} id @param {number} timeoutMs */
export async function waitForEnd(id, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!(await isAlive(id))) return true;
    await sleep(POLL_MS);
  }
  return false;
}

/** @param {number} pid @param {NodeJS.Signals} signal */
function signalGroup(pid, signal) {
  try {
    process.kill(-pid, signal);
  } catch {
    // The group is already gone.
  }
}

/** Ends a process we started, and what it started. @param {ProcessId} id */
export async function stopProcess(id, timeoutMs = STOP_TIMEOUT_MS) {
  if (!(await isAlive(id))) return;
  try {
    process.kill(id.pid, "SIGTERM");
  } catch {
    return;
  }
  await waitForEnd(id, timeoutMs);
  signalGroup(id.pid, "SIGKILL");
}

/**
 * Starts a long-running process in a group of its own. Ctrl+C then reaches only
 * us, and we can stop things in the right order.
 * @param {string} log
 * @param {string} command
 * @param {string[]} args
 * @param {{ cwd: string, env: Environment }} options
 */
export function startProcess(log, command, args, options) {
  const output = openSync(log, "a", 0o600);
  const child = spawn(command, args, {
    cwd: options.cwd,
    env: /** @type {NodeJS.ProcessEnv} */ (options.env),
    detached: true,
    stdio: ["ignore", output, output],
  });
  closeSync(output);
  return child;
}

/** Keeps the log of the run before. @param {string} log */
export function rotateLog(log) {
  if (existsSync(log)) renameSync(log, `${log}.1`);
}

/** @param {string} file @returns {RunState | null} */
export function readState(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}

/** @param {string} file @param {RunState} state */
export function writeState(file, state) {
  writePrivate(file, `${JSON.stringify(state, null, 2)}\n`);
}

/** @param {string} file */
export function removeState(file) {
  rmSync(file, { force: true });
}
