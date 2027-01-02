// @ts-check
import { connect, createServer } from "node:net";
import { CliError } from "./ui.mjs";

const HOST = "127.0.0.1";
const PORTS_TO_TRY = 100;
const CONNECT_TIMEOUT_MS = 1000;

/** @param {number} port @returns {Promise<boolean>} */
export function isAnswering(port) {
  return new Promise((resolve) => {
    const socket = connect({ host: HOST, port, timeout: CONNECT_TIMEOUT_MS });
    const finish = (/** @type {boolean} */ answer) => {
      socket.destroy();
      resolve(answer);
    };
    socket.on("connect", () => finish(true));
    socket.on("error", () => finish(false));
    socket.on("timeout", () => finish(false));
  });
}

/** @param {number} port @returns {Promise<boolean>} */
export async function isFree(port) {
  // Where a program listens on every address, macOS would still let us bind.
  if (await isAnswering(port)) return false;
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen({ host: HOST, port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/**
 * The preferred port of each name, or the next free one. No port is used twice.
 * @template {string} Name
 * @param {Record<Name, number>} preferred
 * @param {(port: number) => Promise<boolean>} [free]
 * @returns {Promise<Record<Name, number>>}
 */
export async function pickPorts(preferred, free = isFree) {
  /** @type {Partial<Record<Name, number>>} */
  const picked = {};
  const used = new Set();
  for (const name of /** @type {Name[]} */ (Object.keys(preferred))) {
    const first = preferred[name];
    for (let port = first; port < first + PORTS_TO_TRY && port <= 65535; port++) {
      if (used.has(port) || !(await free(port))) continue;
      picked[name] = port;
      used.add(port);
      break;
    }
    if (picked[name] === undefined) {
      throw new CliError(`No free port for ${name} from ${first} on.`);
    }
  }
  return /** @type {Record<Name, number>} */ (picked);
}
