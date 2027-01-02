// @ts-check
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** @typedef {Record<string, string>} Settings */

const LOOPBACK = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const COMPOSE_NAME = /[^a-z0-9_-]/g;

/** @param {string} text @returns {Settings} */
export function parseEnv(text) {
  /** @type {Settings} */
  const settings = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*(?:export\s+)?([A-Za-z_]\w*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match) continue;
    const [, name, raw] = match;
    const quoted = /^(["'])(.*?)\1\s*(?:#.*)?$/.exec(raw);
    settings[name] = quoted ? quoted[2] : raw.replace(/(^|\s+)#.*$/, "");
  }
  return settings;
}

/** @param {Settings} settings */
export function formatEnv(settings) {
  const lines = Object.entries(settings).map(([name, value]) => {
    if (/[\r\n"]/.test(value)) throw new Error(`${name} has a character that cannot be saved`);
    return `${name}="${value}"`;
  });
  return `# Written by \`doable start\`. Holds keys: keep it private.\n${lines.join("\n")}\n`;
}

/** @param {string} file @returns {Settings} */
export function readEnvFile(file) {
  return existsSync(file) ? parseEnv(readFileSync(file, "utf8")) : {};
}

/** Only the user may read the result, also while it is being written. */
export function writePrivate(/** @type {string} */ file, /** @type {string} */ text) {
  const temporary = `${file}.${process.pid}.tmp`;
  writeFileSync(temporary, text, { mode: 0o600 });
  chmodSync(temporary, 0o600);
  renameSync(temporary, file);
}

/** @param {string | undefined} address host:port or a URL */
export function isLoopback(address) {
  if (!address) return true;
  const url = URL.parse(address.includes("://") ? address : `tcp://${address}`);
  return url !== null && LOOPBACK.has(url.hostname);
}

/**
 * Where everything is, and what was set. In a clone that has its own .env, that
 * file keeps deciding, as it does for `bun run dev`.
 * @param {{ checkout: string | null, env?: Record<string, string | undefined>, home?: string }} input
 */
export function loadConfig({ checkout, env = process.env, home = os.homedir() }) {
  const own = checkout
    ? { ...readEnvFile(path.join(checkout, ".env")), ...readEnvFile(path.join(checkout, ".env.local")) }
    : {};
  const hasOwn = checkout !== null && existsSync(path.join(checkout, ".env"));
  const configured = env.DOABLE_HOME || own.DOABLE_HOME;
  const base = env.DOABLE_HOME ? process.cwd() : (checkout ?? process.cwd());
  const directory = configured
    ? path.resolve(base, configured)
    : hasOwn
      ? path.join(/** @type {string} */ (checkout), ".doable")
      : path.join(home, ".doable");
  const file = path.join(directory, "config.env");
  const saved = readEnvFile(file);
  /** @type {Settings} */
  const shell = {};
  for (const [name, value] of Object.entries(env)) if (value !== undefined) shell[name] = value;

  // Compose names a project after its folder. A clone keeps that name, and with
  // it the database it already has; any other home gets a database of its own.
  const project = hasOwn
    ? env.COMPOSE_PROJECT_NAME || path.basename(/** @type {string} */ (checkout)).toLowerCase().replace(COMPOSE_NAME, "")
    : `doable-${createHash("sha256").update(directory).digest("hex").slice(0, 8)}`;

  return {
    directory,
    file,
    project,
    saved,
    settings: /** @type {Settings} */ ({ ...saved, ...own, ...shell }),
    /** Names that the clone or the shell decides, whatever is saved. */
    fixed: new Set([...Object.keys(own), ...Object.keys(shell)]),
    logs: path.join(directory, "logs"),
    data: path.join(directory, "data"),
    tools: path.join(directory, "tools"),
    backups: path.join(directory, "backups"),
    state: path.join(directory, "run.json"),
  };
}

/** @typedef {ReturnType<typeof loadConfig>} Config */

/** @param {Config} config */
export function prepareHome(config) {
  mkdirSync(config.directory, { recursive: true, mode: 0o700 });
  for (const folder of [config.logs, config.data, config.backups]) {
    mkdirSync(folder, { recursive: true, mode: 0o700 });
  }
}

/** @param {Config} config @param {Settings} changes */
export function saveSettings(config, changes) {
  config.saved = { ...config.saved, ...changes };
  config.settings = { ...config.settings, ...changes };
  prepareHome(config);
  writePrivate(config.file, formatEnv(config.saved));
}
