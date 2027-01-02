// @ts-check
import { writeFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  identify,
  isAlive,
  killRunningCommands,
  readState,
  removeState,
  rotateLog,
  startProcess,
  stopProcess,
  writeState,
} from "./processes.mjs";
import { stopContainers } from "./services.mjs";
import { CliError } from "./ui.mjs";

/** @typedef {import("./processes.mjs").RunState} RunState */
/** @typedef {{ command: string, args: string[], cwd: string, env: import("./processes.mjs").Environment }} Command */

const MAX_RESTARTS = 5;
const RESTART_WINDOW_MS = 5 * 60_000;
const FIRST_RESTART_DELAY_MS = 500;
/** The worker and the app go first: they use the other two. */
const STOP_ORDER = [["app", "worker"], ["temporal"], ["database"]];

/** Ends what a run started. Also used after one that was killed. @param {RunState} state @param {string} app */
export async function stopEverything(state, app) {
  for (const group of STOP_ORDER) {
    await Promise.all(group.map((name) => state.processes[name] && stopProcess(state.processes[name])));
  }
  await stopContainers({ app, project: state.project }, state.containers);
}

/** Owns everything one `doable start` started, and keeps it running. */
export class Supervisor {
  /** @param {import("./config.mjs").Config} config @param {string} app */
  constructor(config, app) {
    this.config = config;
    this.app = app;
    this.stopping = false;
    /** @type {Map<string, import("node:child_process").ChildProcess>} */
    this.children = new Map();
    /** @type {Map<string, number[]>} */
    this.restarts = new Map();
    /** @type {(name: string) => void} */
    this.onRestart = () => {};
    /** @type {Promise<never>} */
    this.failure = new Promise((_, reject) => {
      this.fail = reject;
    });
    this.failure.catch(() => {});
    /** @type {RunState} */
    this.state = {
      supervisor: { pid: 0, started: "" },
      ready: false,
      url: "",
      services: "local",
      project: config.project,
      containers: [],
      processes: {},
    };
  }

  /**
   * Only one run per home. Returns the other run if there is one. What a killed
   * run left behind is cleaned up first.
   * @returns {Promise<RunState | null>}
   */
  async claim() {
    const file = this.config.state;
    const previous = readState(file);
    if (previous) {
      if (await isAlive(previous.supervisor)) return previous;
      // Its containers still run; they become ours to stop.
      this.state.containers = previous.containers;
      await stopEverything({ ...previous, containers: [] }, this.app);
      removeState(file);
    }
    this.state.supervisor = await identify(process.pid);
    try {
      writeFileSync(file, JSON.stringify(this.state), { flag: "wx", mode: 0o600 });
    } catch {
      throw new CliError("Doable is being started by another command.");
    }
    return null;
  }

  /** @param {Partial<RunState>} changes */
  update(changes) {
    Object.assign(this.state, changes);
    if (!this.stopping) writeState(this.config.state, this.state);
  }

  /** @param {string[]} services */
  useContainers(services) {
    this.update({ containers: [...new Set([...this.state.containers, ...services])] });
  }

  /** @param {string} name */
  logFile(name) {
    return path.join(this.config.logs, `${name}.log`);
  }

  /** @param {string} name @param {Command} command */
  async start(name, command) {
    rotateLog(this.logFile(name));
    await this.launch(name, command);
  }

  /** @param {string} name @param {Command} command */
  async launch(name, command) {
    if (this.stopping) return;
    const child = startProcess(this.logFile(name), command.command, command.args, command);
    this.children.set(name, child);
    child.on("error", (error) => this.fail(new CliError(`The ${name} could not start: ${error.message}`)));
    child.on("exit", () => {
      if (!this.stopping && this.children.get(name) === child) void this.restart(name, command);
    });
    if (child.pid === undefined) return;
    const id = await identify(child.pid).catch(() => null);
    if (id) this.update({ processes: { ...this.state.processes, [name]: id } });
  }

  /** @param {string} name @param {Command} command */
  async restart(name, command) {
    const recent = (this.restarts.get(name) ?? []).filter((time) => Date.now() - time < RESTART_WINDOW_MS);
    if (recent.length >= MAX_RESTARTS) {
      this.fail(new CliError(`The ${name} keeps stopping.`, `See why: doable logs ${name}`));
      return;
    }
    this.restarts.set(name, [...recent, Date.now()]);
    this.onRestart(name);
    await sleep(FIRST_RESTART_DELAY_MS * 2 ** recent.length);
    await this.launch(name, command);
  }

  /** @param {string} name */
  hasFailed(name) {
    return (this.restarts.get(name)?.length ?? 0) >= 2;
  }

  /** Stops one process on purpose. @param {string} name */
  async pause(name) {
    this.children.delete(name);
    const id = this.state.processes[name];
    if (id) await stopProcess(id);
  }

  async stop() {
    if (this.stopping) return;
    this.stopping = true;
    killRunningCommands();
    await stopEverything(this.state, this.app);
    removeState(this.config.state);
  }
}
