import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { connect, createServer, type AddressInfo, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";

const GATEWAY = process.env.TEST_GATEWAY ?? path.resolve("docker/sandbox/gateway.mjs");
const REQUEST = "GET / HTTP/1.1\r\nHost: app\r\n\r\n";
const WAIT_MS = 3000;

let root: string;
let port: number;
let gateway: ChildProcess;
let servers: Server[];
let clients: Client[];
let served: string[];

/** One connection that is kept open, as browsers do. */
class Client {
  closed = false;
  received = "";
  private constructor(readonly socket: Socket) {
    socket.on("data", (chunk) => (this.received += chunk));
    socket.on("error", () => {});
    socket.on("close", () => (this.closed = true));
  }

  static async open(): Promise<Client> {
    const socket = connect(port, "127.0.0.1");
    const client = new Client(socket);
    clients.push(client);
    await until(() => !socket.connecting, "a connection");
    return client;
  }

  /** What came back, or "closed" when the connection was ended instead. */
  async ask(): Promise<string> {
    this.received = "";
    this.socket.write(REQUEST);
    await until(() => this.closed || this.received.length > 0, "an answer");
    return this.received ? this.received.split("\r\n\r\n")[1] : "closed";
  }
}

async function until(ready: () => boolean, what: string): Promise<void> {
  const deadline = Date.now() + WAIT_MS;
  while (!ready()) {
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

/** Stands in for an app: answers every request with its own name. */
async function serveRelease(name: string): Promise<void> {
  const live = path.join(root, "releases", name, "live");
  mkdirSync(live, { recursive: true });
  const server = createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", () => {
      served.push(name);
      socket.write(`HTTP/1.1 200 OK\r\nContent-Length: ${name.length}\r\n\r\n${name}`);
    });
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(path.join(live, "preview.sock"), resolve));
}

/** The same steps as `pointTo`. */
function pointTo(name: string): void {
  symlinkSync(path.join("releases", name), path.join(root, "next"));
  renameSync(path.join(root, "next"), path.join(root, "current"));
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const found = (server.address() as AddressInfo).port;
  await new Promise((resolve) => server.close(resolve));
  return found;
}

beforeEach(async () => {
  root = mkdtempSync(path.join(tmpdir(), "gw-"));
  [servers, clients, served] = [[], [], []];
  await serveRelease("first");
  await serveRelease("second");
  pointTo("first");
  port = await freePort();
  gateway = spawn("node", [GATEWAY, String(port), root], { stdio: "ignore" });
  let answers = false;
  while (!answers) {
    const probe = connect(port, "127.0.0.1");
    answers = await new Promise<boolean>((resolve) => {
      probe.on("connect", () => resolve(true));
      probe.on("error", () => resolve(false));
    });
    probe.destroy();
    if (!answers) await new Promise((resolve) => setTimeout(resolve, 20));
  }
});

afterEach(() => {
  gateway.kill();
  for (const client of clients) client.socket.destroy();
  for (const server of servers) server.close();
  rmSync(root, { recursive: true, force: true });
});

describe("the address of a deployed app", () => {
  test("a kept connection never reaches the version before a switch", async () => {
    const kept = await Client.open();
    expect(await kept.ask()).toBe("first");
    pointTo("second");
    served = [];
    expect(await kept.ask()).toBe("closed");
    expect(served).toEqual([]);
    expect(await (await Client.open()).ask()).toBe("second");
  });

  test("the first new connection closes idle ones to the old version", async () => {
    const idle = await Client.open();
    expect(await idle.ask()).toBe("first");
    pointTo("second");
    expect(await (await Client.open()).ask()).toBe("second");
    await until(() => idle.closed, "the idle connection to close");
  });

  test("connections to the version that stays are left alone", async () => {
    const kept = await Client.open();
    expect(await kept.ask()).toBe("first");
    // What a switch leaves for a moment, and a switch to the same version.
    symlinkSync(path.join("releases", "second"), path.join(root, "next"));
    await Client.open();
    expect(await kept.ask()).toBe("first");
    rmSync(path.join(root, "next"));
    pointTo("first");
    await Client.open();
    expect(await kept.ask()).toBe("first");
  });

  test("says so when nothing is live, and recovers", async () => {
    const kept = await Client.open();
    expect(await kept.ask()).toBe("first");
    rmSync(path.join(root, "current"));
    expect(await (await Client.open()).ask()).toBe("The app is not running.\n");
    await until(() => kept.closed, "the kept connection to close");
    pointTo("second");
    expect(await (await Client.open()).ask()).toBe("second");
  });
});
