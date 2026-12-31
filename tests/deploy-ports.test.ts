import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type AddressInfo, type Server } from "node:net";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { removeAll } from "@/src/runtime/deploy/local-target";
import { assignPort } from "@/src/runtime/deploy/ports";
import { getDeploymentRoot } from "@/src/runtime/workspace";

const TEST_TIMEOUT_MS = 30_000;
const PROVISION = path.join(process.cwd(), "tests/fixtures/provision.ts");
const CHANGED_ENV = ["DOABLE_HOME", "DEPLOY_PORT_START", "PATH"] as const;

const original = CHANGED_ENV.map((name) => [name, process.env[name]] as const);
let home: string;
let first: number;

/** Stands in for systemd: nothing is running and every unit starts. */
async function fakeSystemd(directory: string): Promise<void> {
  await mkdir(directory);
  for (const [name, code] of [["systemctl", 1], ["systemd-run", 0]] as const) {
    await writeFile(path.join(directory, name), `#!/bin/sh\nexit ${code}\n`);
    await chmod(path.join(directory, name), 0o755);
  }
}

async function listen(port: number): Promise<Server> {
  const server = createServer();
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", resolve);
  });
  return server;
}

async function unusedPort(): Promise<number> {
  const server = await listen(0);
  const { port } = server.address() as AddressInfo;
  await new Promise((resolve) => server.close(resolve));
  // Leaves room above it for the ports a test expects to get.
  return Math.min(port, 60_000);
}

async function deployed(projectId: string, port?: number): Promise<string> {
  const root = getDeploymentRoot(projectId);
  await mkdir(root, { recursive: true });
  if (port) await writeFile(path.join(root, "port"), String(port));
  return projectId;
}

beforeEach(async () => {
  home = await mkdtemp(path.join(os.tmpdir(), "doable-ports-"));
  first = await unusedPort();
  const bin = path.join(home, "bin");
  await fakeSystemd(bin);
  process.env.DOABLE_HOME = home;
  process.env.DEPLOY_PORT_START = String(first);
  process.env.PATH = `${bin}${path.delimiter}${process.env.PATH}`;
});

afterEach(async () => {
  for (const [name, value] of original) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  await rm(home, { recursive: true, force: true });
});

describe("Deployment ports", () => {
  test("projects provisioned at once by separate processes get different ports", async () => {
    const projects = ["one", "two", "three", "four"];
    const children = projects.map((projectId) =>
      spawn(process.execPath, [PROVISION, projectId], {
        env: { ...process.env },
        stdio: ["pipe", "pipe", "inherit"],
      }),
    );
    const exits = children.map((child) => once(child, "exit"));
    const lines = children.map((child) =>
      createInterface({ input: child.stdout })[Symbol.asyncIterator](),
    );
    const nextLines = (): Promise<string[]> =>
      Promise.all(lines.map(async (output) => String((await output.next()).value)));

    expect(await nextLines()).toEqual(projects.map(() => "ready"));
    for (const child of children) child.stdin.end();
    const urls = await nextLines();
    for (const [code] of await Promise.all(exits)) expect(code).toBe(0);
    for (const url of urls) expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/$/);
    expect(new Set(urls).size).toBe(projects.length);
    for (const [index, projectId] of projects.entries()) {
      const port = await readFile(path.join(getDeploymentRoot(projectId), "port"), "utf8");
      expect(urls[index]).toBe(`http://127.0.0.1:${port}/`);
    }
  }, TEST_TIMEOUT_MS);

  test("a stopped app from before claims keeps its port", async () => {
    await deployed("stopped", first);
    expect(await assignPort(await deployed("new"))).toBeGreaterThan(first);
    expect(await assignPort("stopped")).toBe(first);
  });

  test("a project keeps its address while something listens on it", async () => {
    const port = await assignPort(await deployed("one"));
    if (port === null) throw new Error("expected a port");
    const gateway = await listen(port);
    try {
      expect(await assignPort("one")).toBe(port);
    } finally {
      gateway.close();
    }
  });

  test("an attempt that crashed before recording its port gets it back", async () => {
    const port = await assignPort(await deployed("one"));
    await rm(path.join(getDeploymentRoot("one"), "port"));
    expect(await assignPort(await deployed("two"))).not.toBe(port);
    expect(await assignPort("one")).toBe(port);
  });

  test("removing a project frees its port", async () => {
    const port = await assignPort(await deployed("one"));
    await removeAll("one");
    expect(await assignPort(await deployed("two"))).toBe(port);
  });
});
