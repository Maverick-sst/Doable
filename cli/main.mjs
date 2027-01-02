// @ts-check
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { APP, appVersion, prepareApp, prismaCli } from "./app.mjs";
import { HELP, parseOptions } from "./args.mjs";
import { loadConfig, prepareHome, saveSettings } from "./config.mjs";
import { backupName, copyDatabase, dumpExternal, readMigrations } from "./database.mjs";
import { ensureTool } from "./downloads.mjs";
import { describeDocker, judgeMachine, readMachine } from "./machine.mjs";
import { currentSelection, ensureModel, hasModel, ollamaModels } from "./models.mjs";
import { isFree, pickPorts } from "./ports.mjs";
import { findExecutable, isAlive, readState, removeState, runOrFail, waitForEnd } from "./processes.mjs";
import {
  backupContainer,
  containerLogs,
  decideServices,
  localDatabase,
  readPorts,
  savePorts,
  startContainers,
  startLocalServices,
} from "./services.mjs";
import { stopEverything, Supervisor } from "./supervisor.mjs";
import { CliError, Ui } from "./ui.mjs";

/** @typedef {import("./args.mjs").Options} Options */
/** @typedef {import("./config.mjs").Config} Config */
/** @typedef {import("./processes.mjs").RunState} RunState */
/** @typedef {import("./services.mjs").Services} Services */

const APP_PORT = 3000;
const READY_TIMEOUT_MS = 120_000;
const HEALTH_TIMEOUT_MS = 6000;
const STOP_TIMEOUT_MS = 90_000;
const DETACH_TIMEOUT_MS = 20 * 60_000;
const POLL_MS = 300;
const NOT_RUNNING = 3;
const INTERRUPTED = 130;
const LOGS = ["app", "worker", "database", "temporal"];

const isReady = (/** @type {any} */ health) => Boolean(health?.database?.ok && health?.temporal?.ok);

/** @param {string} url @returns {Promise<any>} null when there is no answer */
async function readHealth(url) {
  try {
    const response = await fetch(`${url}/api/health`, { signal: AbortSignal.timeout(HEALTH_TIMEOUT_MS) });
    return await response.json();
  } catch {
    return null;
  }
}

/** @param {string} url */
function openBrowser(url) {
  const opener = ["open", "wslview", "xdg-open"].find((name) =>
    name === "open" ? process.platform === "darwin" : findExecutable(name),
  );
  if (!opener) return;
  const child = spawn(opener, [url], { stdio: "ignore", detached: true });
  child.on("error", () => {});
  child.unref();
}

/** @param {Ui} ui @param {RunState} state @param {boolean} detached */
function announce(ui, state, detached) {
  ui.emit({ event: "ready", url: state.url, services: state.services });
  ui.print(`\n  ${ui.paint("bold", "Doable is running")}   ${ui.paint("cyan", state.url)}`);
  ui.print(
    `  ${ui.paint("dim", detached ? "Stop it with: doable stop" : "Press Ctrl+C to stop. Logs: doable logs")}\n`,
  );
}

/**
 * Applies what this version changes in the database, after a backup.
 * @param {{ config: Config, services: Services, supervisor: Supervisor, ui: Ui, backup: boolean,
 *   restartDatabase: () => Promise<Services> }} input
 * @returns {Promise<Services>}
 */
async function updateDatabase({ config, services, supervisor, ui, backup, restartDatabase }) {
  let current = services;
  const { used, pending } = await readMigrations(APP, current.databaseUrl);
  if (pending.length === 0) {
    ui.line("ok", "Database", "up to date");
    return current;
  }
  if (used && backup) {
    const isFolder = current.database === "local";
    const target = path.join(config.backups, `${backupName()}${isFolder ? "" : ".dump"}`);
    await ui.step(
      "Backup",
      async () => {
        if (current.database === "docker") {
          await backupContainer({ app: APP, project: config.project }, target);
        } else if (current.database === "external") {
          await dumpExternal(current.databaseUrl, target);
        } else {
          await supervisor.pause("database");
          copyDatabase(localDatabase(config), target);
        }
      },
      () => target,
    );
    if (current.database === "local") current = await restartDatabase();
  }
  await ui.step(
    "Database",
    () =>
      runOrFail("Updating the database", process.execPath, [prismaCli(), "migrate", "deploy"], {
        cwd: APP,
        env: { ...process.env, DATABASE_URL: current.databaseUrl },
      }),
    () => `${pending.length} change${pending.length === 1 ? "" : "s"} applied`,
  );
  return current;
}

/**
 * @param {{ config: Config, services: Services, url: string, bun: string, browser: string | null }} input
 * @returns {import("./processes.mjs").Environment}
 */
function appEnvironment({ config, services, url, bun, browser }) {
  return {
    ...config.settings,
    AUTH_MODE: config.settings.AUTH_MODE || "local",
    DATABASE_DRIVER: services.externalDatabase ? config.settings.DATABASE_DRIVER || "pg" : "pg",
    DATABASE_URL: services.databaseUrl,
    DOABLE_HOME: config.directory,
    NEXT_PUBLIC_APP_URL: url,
    NEXT_TELEMETRY_DISABLED: "1",
    NODE_ENV: "production",
    PATH: `${path.dirname(bun)}${path.delimiter}${process.env.PATH}`,
    REDIS_URL: services.redisUrl,
    TEMPORAL_HOST: services.temporalHost,
    TEMPORAL_UI_URL: services.temporalUi,
    ...(services.externalTemporal ? {} : { TEMPORAL_TLS: "false", TEMPORAL_API_KEY: "" }),
    ...(browser ? { DOABLE_BROWSER_PATH: browser } : {}),
  };
}

/** @param {Config} config @param {number | undefined} asked */
async function chooseAppPort(config, asked) {
  if (asked !== undefined) {
    if (!(await isFree(asked))) {
      throw new CliError(`Port ${asked} is in use.`, "Choose another, or leave out --port to get the next free one.");
    }
    return asked;
  }
  const { APP: port } = await pickPorts({ APP: readPorts(config).APP ?? APP_PORT });
  return port;
}

/** @param {Supervisor} supervisor @param {string} url @param {Ui} ui */
async function waitUntilReady(supervisor, url, ui) {
  const workerReady = () => {
    const log = supervisor.logFile("worker");
    return existsSync(log) && readFileSync(log, "utf8").includes("polling queue");
  };
  await ui.step(
    "Doable",
    async (progress) => {
      const deadline = Date.now() + READY_TIMEOUT_MS;
      while (Date.now() < deadline) {
        const worker = workerReady();
        progress(worker ? "starting the app" : "starting the worker");
        if (worker && isReady(await readHealth(url))) return;
        await sleep(POLL_MS);
      }
      throw new CliError("Doable did not get ready in time.", "See why: doable logs app, or doable logs worker");
    },
    () => "ready",
  );
}

/**
 * Asks everything first, so that the long steps need nobody.
 * @param {Config} config @param {Options} options @param {Ui} ui
 */
async function prepareSetup(config, options, ui) {
  ui.heading("Machine");
  const facts = await readMachine({ directory: config.directory, app: APP, settings: config.settings });
  const checks = judgeMachine(facts);
  for (const check of checks) ui.line(check.status, check.label, check.detail, check.fix);
  if (checks.some((check) => check.status === "fail")) {
    throw new CliError("Doable cannot run on this machine yet.", "Fix what is marked ✗ above and run it again.");
  }
  const kind = decideServices({
    asked: options.services,
    saved: config.saved.DOABLE_SERVICES,
    docker: facts.docker,
  });
  if (kind === "local" && facts.docker !== "ready") {
    ui.line("info", "Docker", `${describeDocker(facts.docker)}; not needed`);
  }
  ui.heading("Setup");
  await ensureModel(config, { ...options, memoryGb: facts.memoryGb, ui });
  if (config.saved.DOABLE_SERVICES !== kind) saveSettings(config, { DOABLE_SERVICES: kind });
  return { facts, kind };
}

/** @param {Config} config @param {Options} options @param {Ui} ui */
async function start(config, options, ui) {
  prepareHome(config);
  const supervisor = new Supervisor(config, APP);
  const other = await supervisor.claim();
  if (other) {
    if (!other.ready) throw new CliError("Doable is already starting.", "See how far it is: doable status");
    announce(ui, other, true);
    if (options.open && ui.tty) openBrowser(other.url);
    return 0;
  }

  let interrupts = 0;
  const interrupted = new Promise((resolve) => {
    const onSignal = () => {
      interrupts += 1;
      if (interrupts === 1) resolve(INTERRUPTED);
      else if (interrupts === 2) ui.print("  Still stopping. Nothing is lost if this takes a moment.");
    };
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, onSignal);
  });

  const bringUp = async () => {
    const { facts, kind } = await prepareSetup(config, options, ui);
    if (options.detach) return "detach";
    ui.heading("Starting");
    const bun = await ensureTool("bun", config.tools, ui);
    await prepareApp(bun, ui);

    supervisor.update({ services: kind });
    const context = { config, app: APP, ui, supervisor };
    const startServices = () => (kind === "docker" ? startContainers(context) : startLocalServices(context));
    const services = await updateDatabase({
      config,
      services: await startServices(),
      supervisor,
      ui,
      backup: options.backup,
      restartDatabase: async () => {
        await supervisor.pause("temporal");
        return startServices();
      },
    });

    const port = await chooseAppPort(config, options.port);
    const url = `http://127.0.0.1:${port}`;
    const env = appEnvironment({ config, services, url, bun, browser: facts.browser });
    const next = path.join(APP, "node_modules", "next", "dist", "bin", "next");
    await supervisor.start("worker", { command: path.join(APP, "scripts", "worker.sh"), args: [], cwd: APP, env });
    await supervisor.start("app", {
      command: process.execPath,
      args: [next, "start", "--hostname", "127.0.0.1", "--port", String(port)],
      cwd: APP,
      env,
    });
    await waitUntilReady(supervisor, url, ui);
    savePorts(config, { APP: port });
    supervisor.update({ ready: true, url });
    supervisor.onRestart = (name) => ui.line("warn", name, `stopped by itself and is started again; see: doable logs ${name}`);
    announce(ui, supervisor.state, false);
    if (options.open && ui.tty) openBrowser(url);
    return "running";
  };

  /** @type {unknown} */
  let problem;
  let code = 0;
  try {
    const work = bringUp();
    work.catch(() => {});
    let result = await Promise.race([work, supervisor.failure, interrupted]);
    if (result === "running") result = await Promise.race([supervisor.failure, interrupted]);
    if (result === INTERRUPTED) code = supervisor.state.ready ? 0 : INTERRUPTED;
    if (result === "detach") {
      await supervisor.stop();
      return await startDetached(config, options, ui, interrupted);
    }
  } catch (error) {
    problem = error;
    code = 1;
  }
  ui.print();
  if (Object.keys(supervisor.state.processes).length + supervisor.state.containers.length > 0) {
    await ui.step("Stopping", () => supervisor.stop(), () => "done; your projects are kept");
  } else {
    await supervisor.stop();
  }
  ui.emit({ event: "stopped" });
  if (problem) ui.error(problem);
  // A question or a request may still be open; nothing is left to wait for.
  process.exit(code);
}

/**
 * @param {Config} config @param {Options} options @param {Ui} ui
 * @param {Promise<unknown>} interrupted settles on Ctrl+C
 */
async function startDetached(config, options, ui, interrupted) {
  const log = path.join(config.logs, "start.log");
  const output = openSync(log, "w", 0o600);
  const args = [
    path.join(APP, "cli", "doable.mjs"), "start", "--yes", "--json", "--no-open",
    ...(options.backup ? [] : ["--no-backup"]),
    ...(options.port ? ["--port", String(options.port)] : []),
    // The model was chosen just now. Without this, a clone's .env would win.
    ...(options.provider ? ["--provider", options.provider] : []),
    ...(options.model ? ["--model", options.model] : []),
  ];
  const child = spawn(process.execPath, args, { detached: true, stdio: ["ignore", output, output] });
  closeSync(output);
  let ended = false;
  let cancelled = false;
  child.on("exit", () => (ended = true));
  child.unref();
  void interrupted.then(() => {
    // It has a terminal of its own, so Ctrl+C here does not reach it.
    cancelled = true;
    if (!ended) child.kill("SIGTERM");
  });

  /** @returns {any[]} */
  const events = () =>
    readFileSync(log, "utf8").split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
  await ui.step(
    "Starting",
    async (progress) => {
      const deadline = Date.now() + DETACH_TIMEOUT_MS;
      while (Date.now() < deadline) {
        if (!cancelled && readState(config.state)?.ready) return;
        if (ended) {
          if (cancelled) throw new CliError("Stopped before it was ready.", "Your projects are kept.");
          const error = events().find((event) => event.event === "error");
          throw new CliError(error?.message ?? "Doable stopped while starting.", error?.fix ?? `See ${log}`);
        }
        progress(cancelled ? "stopping" : (events().at(-1)?.label ?? ""));
        await sleep(POLL_MS);
      }
      throw new CliError("Doable is still not ready.", "See how far it is: doable status");
    },
    () => "in the background",
  );
  const state = /** @type {RunState} */ (readState(config.state));
  announce(ui, state, true);
  if (options.open && ui.tty) openBrowser(state.url);
  return 0;
}

/** @param {Config} config @param {Ui} ui */
async function stop(config, ui) {
  const state = readState(config.state);
  if (!state) {
    ui.line("info", "Doable", "is not running");
    return 0;
  }
  await ui.step(
    "Stopping",
    async () => {
      if (await isAlive(state.supervisor)) {
        process.kill(state.supervisor.pid, "SIGTERM");
        if (await waitForEnd(state.supervisor, STOP_TIMEOUT_MS)) return;
        throw new CliError("Doable is still stopping.", "Look again in a moment: doable status");
      }
      // It was killed, so what it started is still here.
      await stopEverything(state, APP);
      removeState(config.state);
    },
    () => "done; your projects are kept",
  );
  return 0;
}

/** @param {Config} config @param {Ui} ui */
async function status(config, ui) {
  const state = readState(config.state);
  const alive = state !== null && (await isAlive(state.supervisor));
  if (!alive) {
    ui.emit({ event: "status", running: false });
    if (!ui.json) ui.line("info", "Doable", state ? "was killed; `doable stop` cleans up" : "is not running");
    return NOT_RUNNING;
  }
  const health = state.ready ? await readHealth(state.url) : null;
  const processes = Object.fromEntries(
    await Promise.all(
      Object.entries(state.processes).map(async ([name, id]) => [name, await isAlive(id)]),
    ),
  );
  const selection = currentSelection(config.settings);
  ui.emit({
    event: "status", running: true, ready: state.ready, healthy: isReady(health), url: state.url,
    services: state.services, processes, model: selection, home: config.directory,
  });
  if (ui.json) return 0;
  if (!state.ready) ui.line("info", "Doable", "is starting");
  else ui.line(isReady(health) ? "ok" : "fail", "Doable", isReady(health) ? state.url : `${state.url} does not answer as it should`);
  for (const [name, runs] of Object.entries(processes)) ui.line(runs ? "ok" : "fail", name, runs ? "running" : "stopped");
  if (state.services === "docker") {
    ui.line(health?.database?.ok ? "ok" : "fail", "database", "in Docker");
    ui.line(health?.temporal?.ok ? "ok" : "fail", "temporal", "in Docker");
  }
  if (selection) ui.line("info", "Model", `${selection.model}, ${selection.provider}`);
  ui.line("info", "Home", config.directory);
  return 0;
}

/** @param {Config} config @param {Options} options @param {Ui} ui */
async function logs(config, options, ui) {
  if (options.target && !LOGS.includes(options.target)) {
    throw new CliError(`There is no log "${options.target}".`, `Logs: ${LOGS.join(", ")}`);
  }
  const wanted = options.target ? [options.target] : ["app", "worker"];
  const inDocker = config.saved.DOABLE_SERVICES === "docker";
  for (const name of wanted) {
    if (inDocker && ["database", "temporal"].includes(name)) {
      const where = { app: APP, project: config.project };
      return await attach("docker", containerLogs(where, name, options.lines, options.follow));
    }
  }
  const files = wanted.map((name) => path.join(config.logs, `${name}.log`)).filter((file) => existsSync(file));
  if (files.length === 0) {
    ui.line("info", "Logs", "none yet");
    return 0;
  }
  return attach("tail", ["-n", String(options.lines), ...(options.follow ? ["-F"] : []), ...files]);
}

/** @param {string} command @param {string[]} args @returns {Promise<number>} */
function attach(command, args) {
  return new Promise((resolve) => {
    const child = spawn(command, args, { stdio: "inherit" });
    // Ctrl+C reaches the child too, and ends it.
    process.on("SIGINT", () => {});
    child.on("error", () => resolve(1));
    child.on("close", (code) => resolve(code ?? 0));
  });
}

/** Changes nothing, also not on a first run. @param {Config} config @param {Ui} ui */
async function doctor(config, ui) {
  ui.heading("Machine");
  const facts = await readMachine({ directory: config.directory, app: APP, settings: config.settings });
  const checks = judgeMachine(facts);
  const services = config.saved.DOABLE_SERVICES;
  checks.push({
    status: facts.docker === "ready" || services !== "docker" ? "ok" : "fail",
    label: "Docker",
    detail: describeDocker(facts.docker) + (facts.docker === "ready" || services === "docker" ? "" : "; not needed"),
    ...(facts.docker !== "ready" && services === "docker" ? { fix: "Your projects are in a database in Docker. Start Docker." } : {}),
  });
  checks.push({ status: "ok", label: "Bun", detail: findExecutable("bun") ? "installed" : "downloaded when it is needed" });
  for (const check of checks) ui.line(check.status, check.label, check.detail, check.fix);

  ui.heading("Setup");
  ui.line("info", "Home", config.directory);
  const selection = currentSelection(config.settings);
  if (!selection) ui.line("info", "Model", "chosen on the first start");
  else if (selection.provider === "ollama") {
    const names = await ollamaModels(config.settings);
    const found = names !== null && hasModel(names, selection.model);
    ui.line(
      found ? "ok" : "fail", "Model", `${selection.model}, ollama`,
      found ? undefined : names ? `Download it: ollama pull ${selection.model}` : "Ollama is not running. Start it.",
    );
    if (!found) return 1;
  } else ui.line("ok", "Model", `${selection.model}, ${selection.provider}, key is set`);
  const state = readState(config.state);
  const running = state !== null && (await isAlive(state.supervisor));
  ui.line("info", "Running", running ? state.url || "starting" : "no");
  return checks.some((check) => check.status === "fail") ? 1 : 0;
}

/** @param {string[]} argv @returns {Promise<number>} the exit code */
export async function main(argv) {
  // A closed terminal or pipe must not end us before we have cleaned up.
  process.stdout.on("error", () => {});
  process.stderr.on("error", () => {});
  process.stdin.on("error", () => {});
  let ui = new Ui({ json: argv.includes("--json") });
  try {
    const options = parseOptions(argv);
    ui = new Ui({ json: options.json });
    if (options.help) {
      process.stdout.write(HELP);
      return 0;
    }
    if (options.version) {
      process.stdout.write(`${appVersion()}\n`);
      return 0;
    }
    const config = loadConfig({ checkout: APP });
    if (options.command === "stop") return await stop(config, ui);
    if (options.command === "status") return await status(config, ui);
    if (options.command === "logs") return await logs(config, options, ui);
    ui.print(`\n  ${ui.paint("bold", "doable")} ${ui.paint("dim", appVersion())}`);
    if (options.command === "doctor") return await doctor(config, ui);
    return await start(config, options, ui);
  } catch (error) {
    ui.error(error);
    return 1;
  }
}
