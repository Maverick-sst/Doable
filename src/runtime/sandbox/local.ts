import { spawn, type ChildProcess } from "node:child_process";
import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, realpathSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { connect, createServer, type Server } from "node:net";
import os from "node:os";
import path from "node:path";
import { SandboxError } from "./errors";
import { startRegistryProxy } from "./registry-proxy";
import { intFromEnv, SANDBOX_ENV, waitForHttp } from "./shared";
import type {
  PreviewPlan,
  SandboxAdapter,
  SandboxAvailability,
  SandboxCreateOptions,
  SandboxExecOptions,
  SandboxExecResult,
  SandboxHandle,
  SandboxPreview,
} from "./types";

const STATE_PREFIX = "doable-local-";
const PROXY_URL = "http://127.0.0.1:3128";
/** Linux O_PATH; Node does not export it. */
const O_PATH = 0o10000000;
const PROBE_TIMEOUT_MS = 10_000;
const COPY_TIMEOUT_MS = 120_000;
const LOG_TAIL_CHARS = 4_000;

function bwrapBinary(): string {
  return process.env.DOABLE_BWRAP ?? "bwrap";
}

/** Absolute, for a service manager that does not share our PATH. */
export function bwrapPath(): string {
  return process.env.DOABLE_BWRAP ?? findExecutable("bwrap") ?? "/usr/bin/bwrap";
}

interface RunResult {
  code: number | null;
  output: string;
  timedOut: boolean;
  durationMs: number;
}

/** Keeps the end of the output: that is where builds report their errors. */
export function run(
  command: string,
  args: string[],
  options: { timeoutMs: number; stdin?: ChildProcess; signal?: AbortSignal },
): Promise<RunResult> {
  const cap = intFromEnv("SANDBOX_OUTPUT_CAP_BYTES", 200_000);
  const started = Date.now();
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      stdio: [options.stdin ? "pipe" : "ignore", "pipe", "pipe"],
      signal: options.signal,
      killSignal: "SIGKILL",
    });
    let output = "";
    let timedOut = false;
    const collect = (chunk: Buffer): void => {
      output = (output + chunk.toString("utf8")).slice(-cap);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    if (options.stdin?.stdout && child.stdin) {
      child.stdin.on("error", () => undefined);
      options.stdin.stdout.pipe(child.stdin);
    }
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, options.timeoutMs);
    const finish = (code: number | null): void => {
      clearTimeout(timer);
      resolve({ code, output, timedOut, durationMs: Date.now() - started });
    };
    child.on("error", (error) => {
      output += error.message;
      finish(null);
    });
    child.on("close", finish);
  });
}

/** Binds single tool files, so a Node under $HOME never exposes $HOME. */
function toolchainBinds(): string[] {
  const binds: string[] = [];
  const node = findExecutable("node");
  if (node && !node.startsWith("/usr/")) {
    const root = path.dirname(path.dirname(node));
    binds.push("--ro-bind", node, "/opt/node/bin/node");
    for (const [name, entry] of [
      ["npm", "npm/bin/npm-cli.js"],
      ["npx", "npm/bin/npx-cli.js"],
      ["corepack", "corepack/dist/corepack.js"],
    ]) {
      const pkg = entry.split("/")[0];
      const source = path.join(root, "lib/node_modules", pkg);
      if (!existsSync(source)) continue;
      const target = `/opt/node/lib/node_modules/${pkg}`;
      if (!binds.includes(target)) binds.push("--ro-bind", source, target);
      binds.push("--symlink", `../lib/node_modules/${entry}`, `/opt/node/bin/${name}`);
    }
  }
  const bun = findExecutable("bun");
  if (bun && !bun.startsWith("/usr/")) {
    binds.push("--ro-bind", bun, "/opt/bun/bun");
  }
  return binds;
}

function findExecutable(name: string): string | null {
  for (const directory of (process.env.PATH ?? "").split(path.delimiter)) {
    const candidate = path.join(directory, name);
    if (directory && existsSync(candidate)) return realpathSync(candidate);
  }
  return null;
}

/** /bin, /lib and friends are links into /usr on current distributions. */
function systemBinds(): string[] {
  const binds = ["--ro-bind", "/usr", "/usr"];
  for (const directory of ["bin", "sbin", "lib", "lib64"]) {
    const host = `/${directory}`;
    if (!existsSync(host)) continue;
    if (lstatSync(host).isSymbolicLink()) {
      binds.push("--symlink", `usr/${directory}`, host);
    } else {
      binds.push("--ro-bind", host, host);
    }
  }
  return [
    ...binds,
    "--ro-bind-try", "/etc/alternatives", "/etc/alternatives",
    "--ro-bind-try", "/etc/ssl/certs", "/etc/ssl/certs",
  ];
}

const ISOLATION = [
  "--unshare-all",
  "--unshare-user",
  "--disable-userns",
  "--die-with-parent",
  "--new-session",
  "--cap-drop", "ALL",
  "--hostname", "sandbox",
  "--clearenv",
];

/** Kubernetes writes 1Gi; systemd wants 1G. */
export function systemdMemory(value: string): string {
  return value.replace(/i$/, "");
}

export function limitProperties(): string[] {
  const cpu = Number.parseFloat(process.env.SANDBOX_CPU_LIMIT ?? "2");
  return [
    "-p", `MemoryMax=${systemdMemory(process.env.SANDBOX_MEMORY_LIMIT ?? "2Gi")}`,
    "-p", "MemorySwapMax=0",
    "-p", `CPUQuota=${Math.round((cpu > 0 ? cpu : 2) * 100)}%`,
    "-p", "TasksMax=512",
  ];
}

function limitArgs(): string[] {
  return ["--user", "--scope", "--quiet", "--collect", ...limitProperties(), "--"];
}

/**
 * Opens the preview socket without following links. The sandbox can write to
 * that directory, so connecting by path would let it swap in a link to a host
 * socket such as Docker's.
 */
function openSocket(socketPath: string): number | null {
  let fd: number;
  try {
    fd = openSync(socketPath, O_PATH | constants.O_NOFOLLOW);
  } catch {
    return null;
  }
  if (fstatSync(fd).isSocket()) return fd;
  closeSync(fd);
  return null;
}

const PROXY_ENV: Record<string, string> = {
  HTTPS_PROXY: PROXY_URL,
  https_proxy: PROXY_URL,
  HTTP_PROXY: PROXY_URL,
  http_proxy: PROXY_URL,
  NO_PROXY: "localhost,127.0.0.1",
  no_proxy: "localhost,127.0.0.1",
};

/** What every isolated process gets: the system, a toolchain and no more. */
export function baseArgs(): string[] {
  return [
    ...ISOLATION,
    ...systemBinds(),
    ...toolchainBinds(),
    "--ro-bind", path.resolve("docker/sandbox"), "/opt/doable",
    "--proc", "/proc",
    "--dev", "/dev",
    "--setenv", "PATH", "/opt/node/bin:/opt/bun:/usr/local/bin:/usr/bin:/bin",
  ];
}

/**
 * bubblewrap arguments for one command over a state directory. Without
 * `proxyDir` the command has no way out at all.
 */
export function isolatedArgs(input: {
  stateDir: string;
  inner: string[];
  env?: Record<string, string>;
  proxyDir?: string;
  /** Holds the socket the app is served on. Defaults to the state's own. */
  previewDir?: string;
  /** Mounted at /data for apps that keep something between releases. */
  dataDir?: string;
}): string[] {
  const env = {
    ...SANDBOX_ENV,
    DATA_DIR: input.dataDir ? "/data" : "/tmp/data",
    ...input.env,
  };
  return [
    ...baseArgs(),
    "--ro-bind", path.join(input.stateDir, "passwd"), "/etc/passwd",
    "--bind", path.join(input.stateDir, "tmp"), "/tmp",
    "--bind", path.join(input.stateDir, "home"), "/home/sandbox",
    "--bind", path.join(input.stateDir, "workspace"), "/workspace",
    ...(input.proxyDir ? ["--ro-bind", input.proxyDir, "/run/doable"] : []),
    ...(input.dataDir ? ["--bind", input.dataDir, "/data"] : []),
    "--bind", input.previewDir ?? path.join(input.stateDir, "preview"), "/run/doable-preview",
    "--chdir", "/workspace",
    ...Object.entries(env).flatMap(([key, value]) => ["--setenv", key, value]),
    "--",
    ...input.inner,
  ];
}

/** Command that runs an app and offers its port on the preview socket. */
export function serveCommand(plan: { command: string; port: number }): string[] {
  return ["node", "/opt/doable/bridge.mjs", plan.command, String(plan.port)];
}

/** Makes a sandboxed app's socket reachable on a loopback port. */
export async function forwardSocket(
  socketPath: string,
): Promise<{ url: string; close(): void }> {
  let socketFd: number | null = null;
  const server = createServer((client) => {
    socketFd ??= openSocket(socketPath);
    if (socketFd === null) {
      client.destroy();
      return;
    }
    const upstream = connect({ path: `/proc/self/fd/${socketFd}` });
    client.pipe(upstream).pipe(client);
    client.on("error", () => upstream.destroy());
    upstream.on("error", () => client.destroy());
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address && typeof address === "object") resolve(address.port);
      else reject(new Error("Could not allocate a preview port"));
    });
  });
  return {
    url: `http://127.0.0.1:${port}/`,
    close() {
      server.close();
      if (socketFd !== null) closeSync(socketFd);
      socketFd = null;
    },
  };
}

class LocalHandle implements SandboxHandle {
  readonly details: Record<string, string>;
  private preview: SandboxPreview | null = null;

  constructor(
    readonly id: string,
    private readonly state: string,
    private readonly proxyDir: string,
    private readonly proxy: Server,
    private readonly limited: boolean,
    private readonly keepState: boolean,
  ) {
    this.details = { limits: limited ? "systemd" : "none" };
  }

  private commandLine(
    inner: string[],
    env: Record<string, string> = {},
  ): [string, string[]] {
    const args = isolatedArgs({
      stateDir: this.state,
      proxyDir: this.proxyDir,
      inner,
      env: { ...PROXY_ENV, ...env },
    });
    return this.limited
      ? ["systemd-run", [...limitArgs(), bwrapBinary(), ...args]]
      : [bwrapBinary(), args];
  }

  async exec(
    command: string,
    options: SandboxExecOptions,
  ): Promise<SandboxExecResult> {
    const [binary, args] = this.commandLine(
      ["node", "/opt/doable/bridge.mjs", command],
      options.env,
    );
    const result = await run(binary, args, {
      timeoutMs: options.timeoutMs,
      signal: options.signal,
    });
    return {
      exitCode: result.timedOut ? 124 : (result.code ?? 1),
      output: result.output,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
    };
  }

  /** Unpacked inside the sandbox, so a planted link cannot redirect a write. */
  async copyIn(sourceDir: string): Promise<void> {
    const tar = spawn("tar", ["-C", sourceDir, "-cf", "-", "."], {
      stdio: ["ignore", "pipe", "ignore"],
    });
    tar.on("error", () => undefined);
    const [binary, args] = this.commandLine(["tar", "-xf", "-", "-C", "/workspace"]);
    const result = await run(binary, args, { timeoutMs: COPY_TIMEOUT_MS, stdin: tar });
    if (result.code !== 0) {
      throw new SandboxError(
        "copy_failed",
        `Could not copy the workspace into the sandbox: ${result.output.slice(-800)}`,
      );
    }
  }

  async startPreview(
    plan: PreviewPlan,
    timeoutMs: number,
  ): Promise<SandboxPreview | null> {
    if (!plan) return null;
    const [binary, args] = this.commandLine(serveCommand(plan));
    const child = spawn(binary, args, { stdio: ["ignore", "pipe", "pipe"] });
    let log = "";
    const collect = (chunk: Buffer): void => {
      log = (log + chunk.toString("utf8")).slice(-LOG_TAIL_CHARS);
    };
    child.stdout?.on("data", collect);
    child.stderr?.on("data", collect);
    child.on("error", (error) => {
      log += error.message;
    });

    const forward = await forwardSocket(
      path.join(this.state, "preview", "preview.sock"),
    );
    const { url } = forward;
    const stop = async (): Promise<void> => {
      child.kill("SIGKILL");
      forward.close();
      this.preview = null;
    };
    try {
      await waitForHttp(url, timeoutMs, () =>
        child.exitCode === null
          ? null
          : new SandboxError(
              "preview_exited",
              `Preview server exited (${child.exitCode})`,
            ),
      );
    } catch (error) {
      await stop();
      if (error instanceof SandboxError && log.trim()) {
        throw new SandboxError(error.code, `${error.message}\n${log.trim()}`);
      }
      throw error;
    }
    this.preview = { url, stop };
    return this.preview;
  }

  async destroy(): Promise<void> {
    await this.preview?.stop();
    this.proxy.close();
    await rm(this.proxyDir, { recursive: true, force: true });
    if (!this.keepState) await rm(this.state, { recursive: true, force: true });
  }
}

/** Removes sandboxes left by a worker that was killed. */
async function sweepAbandoned(): Promise<void> {
  const root = os.tmpdir();
  for (const name of await readdir(root)) {
    const pid = Number(
      new RegExp(`^${STATE_PREFIX}(\\d+)-`).exec(name)?.[1] ?? Number.NaN,
    );
    if (!Number.isInteger(pid) || existsSync(`/proc/${pid}`)) continue;
    await rm(path.join(root, name), { recursive: true, force: true }).catch(
      () => undefined,
    );
  }
}

/**
 * Runs a project in Linux namespaces through bubblewrap: no Docker, no root.
 * The kernel is shared with the host, so this is a weaker boundary than a VM
 * or a cluster; it is meant for code your own agents wrote.
 */
export class LocalSandboxAdapter implements SandboxAdapter {
  readonly kind = "local";
  private limited: boolean | null = null;

  async available(): Promise<SandboxAvailability> {
    if (process.env.SANDBOX_ENABLED === "false") {
      return { available: false, reason: "SANDBOX_ENABLED=false" };
    }
    if (process.platform !== "linux") {
      return { available: false, reason: "The local sandbox needs Linux" };
    }
    if (!findExecutable("node")) {
      return { available: false, reason: "node is not on PATH" };
    }
    const probe = await run(
      bwrapBinary(),
      [...ISOLATION, ...systemBinds(), "--proc", "/proc", "--dev", "/dev", "--", "/bin/sh", "-c", ":"],
      { timeoutMs: PROBE_TIMEOUT_MS },
    );
    if (probe.code !== 0) {
      return {
        available: false,
        reason: `bubblewrap (bwrap) cannot run: ${probe.output.trim().slice(0, 300)}`,
      };
    }
    return { available: true };
  }

  async create(
    options: SandboxCreateOptions & {
      /** Keep everything here after `destroy`, to run it later. */
      stateDir?: string;
    },
  ): Promise<SandboxHandle> {
    await sweepAbandoned();
    this.limited ??=
      (await run("systemd-run", [...limitArgs(), "true"], {
        timeoutMs: PROBE_TIMEOUT_MS,
      })).code === 0;

    const tempDir = (): Promise<string> =>
      mkdtemp(path.join(os.tmpdir(), `${STATE_PREFIX}${process.pid}-`));
    const state = options.stateDir ?? (await tempDir());
    // Apart from the state: a socket path may only be about 100 characters.
    const proxyDir = await tempDir();
    let handle: LocalHandle | null = null;
    try {
      for (const name of ["workspace", "home", "tmp", "preview"]) {
        await mkdir(path.join(state, name), { recursive: true });
      }
      const { uid, gid } = os.userInfo();
      await writeFile(
        path.join(state, "passwd"),
        `sandbox:x:${uid}:${gid}::/home/sandbox:/bin/sh\n`,
      );
      const proxy = await startRegistryProxy(path.join(proxyDir, "proxy.sock"));
      handle = new LocalHandle(
        options.runId,
        state,
        proxyDir,
        proxy,
        this.limited,
        options.stateDir !== undefined,
      );
      await handle.copyIn(options.sourceDir);
      return handle;
    } catch (error) {
      if (handle) await handle.destroy();
      else {
        await rm(proxyDir, { recursive: true, force: true });
        if (!options.stateDir) await rm(state, { recursive: true, force: true });
      }
      throw error;
    }
  }
}
