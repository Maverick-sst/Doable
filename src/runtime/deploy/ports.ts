import { mkdir, readdir, readFile, readlink, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import path from "node:path";
import { intFromEnv } from "@/src/runtime/sandbox";
import {
  getDeploymentRoot,
  getDeploymentsRoot,
  getPortClaimsRoot,
} from "@/src/runtime/workspace";

/**
 * Gives every deployed project a port of its own, for as long as it exists.
 *
 *   <deployment>/port    the project's port, kept while its app is stopped
 *   <claims>/<port>      a link naming the project that owns the port
 *
 * Creating a link fails when it exists, so of all processes that want a port
 * exactly one gets it. Deployments from before claims have only the `port` file.
 */

const FIRST_PORT = 4300;
const PORT_ATTEMPTS = 200;

async function readPort(projectId: string): Promise<number | null> {
  const file = path.join(getDeploymentRoot(projectId), "port");
  const port = Number(await readFile(file, "utf8").catch(() => ""));
  return port > 0 ? port : null;
}

async function recordedPorts(): Promise<Set<number>> {
  const projects = await readdir(getDeploymentsRoot()).catch(() => []);
  const ports = await Promise.all(projects.map(readPort));
  return new Set(ports.filter((port) => port !== null));
}

/** Another program may be using a port that no project owns. */
function canListen(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(true)));
  });
}

function claimOwner(port: number | string): Promise<string | null> {
  return readlink(path.join(getPortClaimsRoot(), String(port))).catch(() => null);
}

async function claim(port: number, projectId: string): Promise<boolean> {
  try {
    await symlink(projectId, path.join(getPortClaimsRoot(), String(port)));
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    // Its own claim is left over from an attempt that crashed.
    return (await claimOwner(port)) === projectId;
  }
}

/** The project's port, chosen once. Null when none is left. */
export async function assignPort(projectId: string): Promise<number | null> {
  const existing = await readPort(projectId);
  if (existing !== null) return existing;

  await mkdir(getPortClaimsRoot(), { recursive: true });
  const recorded = await recordedPorts();
  const first = intFromEnv("DEPLOY_PORT_START", FIRST_PORT);
  for (let port = first; port < first + PORT_ATTEMPTS; port += 1) {
    if (recorded.has(port) || !(await canListen(port))) continue;
    if (!(await claim(port, projectId))) continue;
    await writeFile(path.join(getDeploymentRoot(projectId), "port"), String(port));
    return port;
  }
  return null;
}

/** Lets other projects use the port of a project that is being removed. */
export async function releasePorts(projectId: string): Promise<void> {
  for (const port of await readdir(getPortClaimsRoot()).catch(() => [])) {
    if ((await claimOwner(port)) === projectId) {
      await rm(path.join(getPortClaimsRoot(), port), { force: true });
    }
  }
}
