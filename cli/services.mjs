// @ts-check
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { isLoopback, writePrivate } from "./config.mjs";
import { canConnect } from "./database.mjs";
import { ensureTool } from "./downloads.mjs";
import { isAnswering, pickPorts } from "./ports.mjs";
import { run, runOrFail } from "./processes.mjs";
import { CliError } from "./ui.mjs";

/**
 * Postgres, Temporal and Redis on 127.0.0.1: in containers, or as plain
 * processes. What the user runs elsewhere is used as it is.
 *
 * @typedef {{
 *   databaseUrl: string, temporalHost: string, temporalUi: string, redisUrl: string,
 *   externalDatabase: boolean, externalTemporal: boolean,
 *   database: "docker" | "local" | "external",
 * }} Services
 */
/**
 * @typedef {{
 *   config: import("./config.mjs").Config, app: string, ui: import("./ui.mjs").Ui,
 *   supervisor: import("./supervisor.mjs").Supervisor,
 * }} Context
 */

const READY_TIMEOUT_MS = 60_000;
const COMPOSE_WAIT_SECONDS = 180;
const PORT_ATTEMPTS = 3;
const POLL_MS = 200;
const COMPOSE_FILE = "docker-compose.local.yml";

const DATABASE = "doable-postgres";
const REDIS = "doable-redis";
const TEMPORAL = ["temporal-postgresql", "temporal-server", "temporal-ui"];

/** Each container port, by the variable that moves it in the compose file. */
const CONTAINER_PORTS = /** @type {const} */ ({
  POSTGRES_PORT: { service: DATABASE, inside: 5432, usual: 5432 },
  REDIS_PORT: { service: REDIS, inside: 6379, usual: 6379 },
  TEMPORAL_DB_PORT: { service: "temporal-postgresql", inside: 5432, usual: 5435 },
  TEMPORAL_PORT: { service: "temporal-server", inside: 7233, usual: 7233 },
  TEMPORAL_UI_PORT: { service: "temporal-ui", inside: 8080, usual: 8080 },
});
/** @typedef {Partial<Record<string, number>>} ContainerPorts */

/** @param {import("./config.mjs").Config} config @returns {Record<string, number>} */
export function readPorts(config) {
  try {
    return JSON.parse(readFileSync(path.join(config.directory, "ports.json"), "utf8"));
  } catch {
    return {};
  }
}

/** Ports stay the same from run to run, so that bookmarks keep working. */
export function savePorts(
  /** @type {import("./config.mjs").Config} */ config,
  /** @type {ContainerPorts} */ ports,
) {
  const all = { ...readPorts(config), ...ports };
  writePrivate(path.join(config.directory, "ports.json"), `${JSON.stringify(all, null, 2)}\n`);
}

/**
 * Which containers run now, and on which ports of this machine.
 * @param {string} output of `docker compose ps --format json`, which is a list
 *   or one object per line, depending on the version
 * @returns {Map<string, Record<number, number>>}
 */
export function parseContainers(output) {
  const text = output.trim();
  /** @type {any[]} */
  const entries = text.startsWith("[")
    ? JSON.parse(text)
    : text.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line));
  return new Map(
    entries
      .filter((entry) => entry.State === "running")
      .map((entry) => [
        entry.Service,
        Object.fromEntries(
          (entry.Publishers ?? [])
            .filter((/** @type {any} */ port) => port.PublishedPort > 0)
            .map((/** @type {any} */ port) => [port.TargetPort, port.PublishedPort]),
        ),
      ]),
  );
}

/** @param {{ app: string, project: string }} where @param {string[]} args */
function compose({ app, project }, args) {
  return ["compose", "-p", project, "-f", path.join(app, COMPOSE_FILE), ...args];
}

/** @param {{ app: string, project: string }} where */
export async function runningContainers(where) {
  const output = await runOrFail("Asking Docker", "docker", compose(where, ["ps", "--format", "json"]), {
    timeoutMs: 20_000,
  });
  return parseContainers(output);
}

/** @param {{ app: string, project: string }} where @param {string[]} services */
export async function stopContainers(where, services) {
  if (services.length === 0) return;
  await run("docker", compose(where, ["stop", ...services]), { timeoutMs: 60_000 });
}

/**
 * Addresses outside this machine are the user's own. So is a database on this
 * machine that lets us in with the address the user gave.
 * @param {Context} context
 */
async function findExternal({ config, app }) {
  const { DATABASE_URL: url, TEMPORAL_HOST: temporal } = config.settings;
  const ownDatabase = Boolean(url) && (!isLoopback(url) || (await canConnect(app, url)));
  return { ownDatabase, ownTemporal: !isLoopback(temporal) };
}

/** @param {Context} context @returns {Promise<Services>} */
export async function startContainers(context) {
  const { config, app, ui, supervisor } = context;
  const where = { app, project: config.project };
  const before = await runningContainers(where);
  const external = await findExternal(context);
  const ownDatabase = external.ownDatabase && !before.has(DATABASE);
  const wanted = [
    ...(ownDatabase ? [] : [DATABASE]),
    REDIS,
    ...(external.ownTemporal ? [] : TEMPORAL),
  ];

  const missing = wanted.filter((service) => !before.has(service));
  let ports = await chooseContainerPorts(config, wanted, before);
  if (missing.length > 0) {
    supervisor.useContainers(missing);
    const images = await missingImages(where, missing);
    await ui.step(
      "Services",
      async (progress) => {
        const download = `downloading ${images} container image${images === 1 ? "" : "s"}`;
        progress(images > 0 ? download : "starting containers");
        for (let attempt = 1; ; attempt++) {
          try {
            await bringUpContainers(where, wanted, ports);
            return;
          } catch (error) {
            // Another program can take a port after we looked.
            const taken = /address already in use|port is already allocated/.test(String(error));
            if (!taken || attempt === PORT_ATTEMPTS) throw error;
            ports = await chooseContainerPorts(config, wanted, await runningContainers(where));
          }
        }
      },
      () => "Docker containers",
    );
  } else {
    ui.line("ok", "Services", "Docker containers, already running");
  }
  savePorts(config, ports);
  reportMoved(ui, ports);

  return {
    databaseUrl: ownDatabase
      ? config.settings.DATABASE_URL
      : `postgresql://doable:doable@127.0.0.1:${ports.POSTGRES_PORT}/doable`,
    temporalHost: external.ownTemporal ? config.settings.TEMPORAL_HOST : `127.0.0.1:${ports.TEMPORAL_PORT}`,
    temporalUi: external.ownTemporal
      ? (config.settings.TEMPORAL_UI_URL ?? "")
      : `http://127.0.0.1:${ports.TEMPORAL_UI_PORT}`,
    redisUrl: `redis://127.0.0.1:${ports.REDIS_PORT}`,
    externalDatabase: ownDatabase,
    externalTemporal: external.ownTemporal,
    database: ownDatabase ? "external" : "docker",
  };
}

/**
 * Running containers keep their ports; the others get the same as last time,
 * or the next free ones.
 * @param {import("./config.mjs").Config} config
 * @param {string[]} wanted
 * @param {ReturnType<typeof parseContainers>} running
 * @returns {Promise<ContainerPorts>}
 */
async function chooseContainerPorts(config, wanted, running) {
  const saved = readPorts(config);
  /** @type {ContainerPorts} */
  const current = {};
  /** @type {Record<string, number>} */
  const preferred = {};
  for (const [name, { service, inside, usual }] of Object.entries(CONTAINER_PORTS)) {
    if (!wanted.includes(service)) continue;
    const port = running.get(service)?.[inside];
    if (port) current[name] = port;
    else preferred[name] = saved[name] ?? usual;
  }
  return { ...current, ...(await pickPorts(preferred)) };
}

/** @param {{ app: string, project: string }} where @param {string[]} wanted @param {ContainerPorts} ports */
async function bringUpContainers(where, wanted, ports) {
  /** @type {import("./processes.mjs").Environment} */
  const env = { ...process.env };
  for (const [name, port] of Object.entries(ports)) env[name] = String(port);
  const up = ["up", "-d", "--wait", "--wait-timeout", String(COMPOSE_WAIT_SECONDS)];
  await runOrFail("Starting the containers", "docker", compose(where, [...up, ...wanted]), { env });

  // After a failed start Docker can bring a container back without its port.
  const running = await runningContainers(where);
  const unreachable = Object.entries(CONTAINER_PORTS)
    .filter(([name, { service, inside }]) => ports[name] && running.get(service)?.[inside] !== ports[name])
    .map(([, { service }]) => service);
  if (unreachable.length === 0) return;
  // The data is in volumes, which stay.
  const again = [...up, "--force-recreate", "--no-deps", ...unreachable];
  await runOrFail("Starting the containers again", "docker", compose(where, again), { env });
}

/** @param {{ app: string, project: string }} where @param {string[]} services */
async function missingImages(where, services) {
  const list = await run("docker", compose(where, ["config", "--images", ...services]), { timeoutMs: 20_000 });
  const images = list.output.split("\n").filter((line) => /^\S+:\S+$/.test(line));
  const found = await Promise.all(
    images.map((image) => run("docker", ["image", "inspect", image], { timeoutMs: 20_000 })),
  );
  return found.filter((result) => result.code !== 0).length;
}

const TITLES = { POSTGRES_PORT: "Postgres", REDIS_PORT: "Redis", TEMPORAL_PORT: "Temporal" };

/** @param {import("./ui.mjs").Ui} ui @param {ContainerPorts} ports */
function reportMoved(ui, ports) {
  const moved = Object.entries(TITLES)
    .filter(([name]) => ports[name] && ports[name] !== CONTAINER_PORTS[/** @type {keyof typeof TITLES} */ (name)].usual)
    .map(([name, title]) => `${title} ${ports[name]}`);
  if (moved.length > 0) ui.line("info", "Ports", `the usual ones are taken, so: ${moved.join(", ")}`);
}

/** @param {string} what @param {number} port @param {() => boolean} failed */
async function waitForPort(what, port, failed) {
  const deadline = Date.now() + READY_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (await isAnswering(port)) return;
    if (failed()) break;
    await sleep(POLL_MS);
  }
  throw new CliError(`${what} did not start.`, `See what it said: doable logs ${what.toLowerCase()}`);
}

/** @param {Context} context @returns {Promise<Services>} */
export async function startLocalServices(context) {
  const { config, app, ui, supervisor } = context;
  const external = await findExternal(context);
  const saved = readPorts(config);
  const temporal = external.ownTemporal ? null : await ensureTool("temporal", config.tools, ui);
  const ports = await pickPorts({
    LOCAL_POSTGRES_PORT: saved.LOCAL_POSTGRES_PORT ?? 5432,
    LOCAL_TEMPORAL_PORT: saved.LOCAL_TEMPORAL_PORT ?? 7233,
    LOCAL_TEMPORAL_UI_PORT: saved.LOCAL_TEMPORAL_UI_PORT ?? 8233,
  });
  // These need no keys, so they are not given any.
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, LANG: process.env.LANG };

  await ui.step(
    "Services",
    async (progress) => {
      if (!external.ownDatabase) {
        progress("starting Postgres");
        await supervisor.start("database", {
          command: process.execPath,
          args: [
            path.join(app, "cli", "postgres.mjs"),
            app,
            localDatabase(config),
            String(ports.LOCAL_POSTGRES_PORT),
          ],
          cwd: app,
          env,
        });
        await waitForPort("Database", ports.LOCAL_POSTGRES_PORT, () => supervisor.hasFailed("database"));
      }
      if (temporal) {
        progress("starting Temporal");
        mkdirSync(path.join(config.data, "temporal"), { recursive: true, mode: 0o700 });
        await supervisor.start("temporal", {
          command: temporal,
          args: [
            "server", "start-dev", "--ip", "127.0.0.1", "--log-level", "error",
            "--port", String(ports.LOCAL_TEMPORAL_PORT),
            "--ui-port", String(ports.LOCAL_TEMPORAL_UI_PORT),
            "--db-filename", path.join(config.data, "temporal", "temporal.db"),
          ],
          cwd: config.data,
          env,
        });
        await waitForPort("Temporal", ports.LOCAL_TEMPORAL_PORT, () => supervisor.hasFailed("temporal"));
      }
    },
    () => "without Docker",
  );
  savePorts(config, ports);
  ui.line("info", "Live updates", "off without Redis; open pages ask for news instead");

  return {
    databaseUrl: external.ownDatabase
      ? config.settings.DATABASE_URL
      : `postgresql://postgres:postgres@127.0.0.1:${ports.LOCAL_POSTGRES_PORT}/postgres?sslmode=disable`,
    temporalHost: external.ownTemporal ? config.settings.TEMPORAL_HOST : `127.0.0.1:${ports.LOCAL_TEMPORAL_PORT}`,
    temporalUi: external.ownTemporal
      ? (config.settings.TEMPORAL_UI_URL ?? "")
      : `http://127.0.0.1:${ports.LOCAL_TEMPORAL_UI_PORT}`,
    redisUrl: config.fixed.has("REDIS_URL") && !isLoopback(config.settings.REDIS_URL) ? config.settings.REDIS_URL : "",
    externalDatabase: external.ownDatabase,
    externalTemporal: external.ownTemporal,
    database: external.ownDatabase ? "external" : "local",
  };
}

/** @param {import("./config.mjs").Config} config */
export const localDatabase = (config) => path.join(config.data, "postgres");

/**
 * Projects live in one database. Starting with the other kind would look as if
 * they were all gone, so the first choice is kept until the user changes it.
 * @param {{ asked?: "docker" | "local", saved?: string, docker: import("./machine.mjs").Facts["docker"] }} input
 * @returns {"docker" | "local"}
 */
export function decideServices({ asked, saved, docker }) {
  const wanted = asked ?? saved;
  if (wanted === "docker" && docker !== "ready") {
    throw new CliError(
      asked ? "Docker cannot be used here." : "Your projects are in a database in Docker, and Docker cannot be used now.",
      asked
        ? "Run `doable doctor` to see why, or leave out --services."
        : "Start Docker and try again. To begin with an empty database instead: doable start --services local",
    );
  }
  if (wanted === "docker" || wanted === "local") return wanted;
  return docker === "ready" ? "docker" : "local";
}

/** @param {{ app: string, project: string }} where @param {string} file */
export async function backupContainer(where, file) {
  const dump = ["exec", "-T", DATABASE, "pg_dump", "-U", "doable", "-d", "doable", "-Fc"];
  await runOrFail("The backup", "docker", compose(where, dump), { toFile: file });
}

/** @param {{ app: string, project: string }} where @param {string} name @param {number} lines @param {boolean} follow */
export function containerLogs(where, name, lines, follow) {
  const services = name === "database" ? [DATABASE] : ["temporal-server"];
  return compose(where, ["logs", "--tail", String(lines), ...(follow ? ["--follow"] : []), ...services]);
}

export const hasLocalDatabase = (/** @type {import("./config.mjs").Config} */ config) =>
  existsSync(localDatabase(config));
