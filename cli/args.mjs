// @ts-check
import { parseArgs } from "node:util";
import { CliError } from "./ui.mjs";

export const COMMANDS = ["start", "stop", "status", "logs", "doctor"];
export const PROVIDERS = ["ollama", "openrouter", "runanywhere"];

/**
 * @typedef {{
 *   command: string, target?: string, yes: boolean, json: boolean, open: boolean,
 *   detach: boolean, follow: boolean, help: boolean, version: boolean, backup: boolean,
 *   provider?: string, model?: string, services?: "docker" | "local",
 *   port?: number, lines: number,
 * }} Options
 */

/** @param {string} name @param {string | undefined} value @param {number} max */
function wholeNumber(name, value, max) {
  if (value === undefined) return undefined;
  const number = Number(value);
  if (!/^\d+$/.test(value) || number < 1 || number > max) {
    throw new CliError(`--${name} needs a number from 1 to ${max}.`);
  }
  return number;
}

/** @param {string} name @param {string | undefined} value @param {string[]} allowed */
function oneOf(name, value, allowed) {
  if (value !== undefined && !allowed.includes(value)) {
    throw new CliError(`--${name} is one of: ${allowed.join(", ")}.`);
  }
  return value;
}

/** @param {string[]} argv @returns {Options} */
export function parseOptions(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      allowNegative: true,
      options: {
        yes: { type: "boolean", short: "y", default: false },
        json: { type: "boolean", default: false },
        open: { type: "boolean", default: true },
        backup: { type: "boolean", default: true },
        detach: { type: "boolean", short: "d", default: false },
        follow: { type: "boolean", short: "f", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
        provider: { type: "string" },
        model: { type: "string" },
        services: { type: "string" },
        port: { type: "string" },
        lines: { type: "string", short: "n", default: "40" },
      },
    });
  } catch (error) {
    const reason = error instanceof Error ? error.message.split(". ")[0] : String(error);
    throw new CliError(reason, "See `doable --help`.");
  }
  const { values, positionals } = parsed;
  const [command = "start", target, ...rest] = positionals;
  if (!COMMANDS.includes(command)) {
    throw new CliError(`There is no command "${command}".`, "See `doable --help`.");
  }
  if (rest.length > 0 || (target !== undefined && command !== "logs")) {
    throw new CliError(`Unexpected "${rest[0] ?? target}".`, "See `doable --help`.");
  }
  return {
    command,
    target,
    yes: values.yes,
    json: values.json,
    open: values.open,
    backup: values.backup,
    detach: values.detach,
    follow: values.follow,
    help: values.help,
    version: values.version,
    provider: oneOf("provider", values.provider, PROVIDERS),
    model: values.model,
    services: /** @type {"docker" | "local" | undefined} */ (
      oneOf("services", values.services, ["docker", "local"])
    ),
    port: wholeNumber("port", values.port, 65535),
    lines: wholeNumber("lines", values.lines, 10_000) ?? 40,
  };
}

export const HELP = `
Usage: doable [command] [options]

  start            Set up on the first run, then start (the default)
  stop             Stop what Doable started
  status           Show what is running
  logs [name]      Show logs: app, worker, database, temporal
  doctor           Check this machine and the setup, and change nothing

Options for start
  -y, --yes              Ask nothing; take the defaults
      --provider <name>  ollama, openrouter or runanywhere
      --model <name>     The model the agents use
  -d, --detach           Return once it runs, and keep it running
      --services <kind>  docker or local, for the database and Temporal
      --port <number>    Port for the app (default 3000, or the next free one)
      --no-open          Do not open the browser
      --no-backup        Update a database of your own without a backup

Options for logs
  -f, --follow           Keep printing
  -n, --lines <number>   How many lines (default 40)

Everywhere
      --json             One JSON object per line
  -h, --help
  -v, --version

Data, settings and keys are kept in ~/.doable, or in DOABLE_HOME.
`;
