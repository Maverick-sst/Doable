import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  checkSandboxCluster,
  isLocalApiServer,
} from "@/src/runtime/sandbox/cluster";
import { KubernetesSandboxAdapter } from "@/src/runtime/sandbox/kubernetes";

const REMOTE = "https://ABC.gr7.ap-south-1.eks.amazonaws.com";
const LOCAL = "https://192.168.49.2:8443";
const ENV_KEYS = [
  "DOABLE_KUBECTL",
  "SANDBOX_ENABLED",
  "SANDBOX_KUBE_CONTEXT",
  "SANDBOX_ALLOW_REMOTE_CLUSTER",
] as const;

function kubeConfig(name: string, server: string): string {
  return JSON.stringify({
    "current-context": "prod",
    contexts: [{ name, context: { cluster: "c" } }],
    clusters: [{ name: "c", cluster: { server } }],
  });
}

let directory: string;
let saved: Record<string, string | undefined>;

/** A stand-in kubectl that records its arguments and serves a kubeconfig. */
async function installFakeKubectl(config: string): Promise<void> {
  await writeFile(path.join(directory, "config.json"), config);
  const binary = path.join(directory, "kubectl");
  await writeFile(
    binary,
    `#!/bin/sh
echo "$*" >> '${directory}/calls'
case "$*" in *"config view"*) cat '${directory}/config.json';; esac
cat > /dev/null
`,
  );
  await chmod(binary, 0o755);
  process.env.DOABLE_KUBECTL = binary;
}

async function calls(): Promise<string[]> {
  const log = await readFile(path.join(directory, "calls"), "utf8");
  return log.trim().split("\n");
}

beforeEach(async () => {
  saved = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
  for (const key of ENV_KEYS) delete process.env[key];
  directory = await mkdtemp(path.join(os.tmpdir(), "doable-kubectl-"));
});

afterEach(async () => {
  for (const key of ENV_KEYS) {
    if (saved[key] === undefined) delete process.env[key];
    else process.env[key] = saved[key];
  }
  await rm(directory, { recursive: true, force: true });
});

describe("sandbox cluster guard", () => {
  test("recognises only loopback and private API servers as local", () => {
    for (const server of [
      LOCAL,
      "https://127.0.0.1:32769",
      "https://localhost:6443",
      "https://[::1]:6443",
      "https://172.18.0.2:6443",
    ]) {
      expect(isLocalApiServer(server)).toBe(true);
    }
    for (const server of [
      REMOTE,
      "https://8.8.8.8",
      "https://172.32.0.1",
      "https://10.evil.example",
      "https://127.0.0.1.evil.example",
      "not a url",
    ]) {
      expect(isLocalApiServer(server)).toBe(false);
    }
  });

  test("refuses a remote context until explicitly allowed", () => {
    process.env.SANDBOX_KUBE_CONTEXT = "prod";
    expect(checkSandboxCluster(kubeConfig("prod", REMOTE)).allowed).toBe(false);
    process.env.SANDBOX_ALLOW_REMOTE_CLUSTER = "true";
    expect(checkSandboxCluster(kubeConfig("prod", REMOTE)).allowed).toBe(true);
  });

  test("a remote current context is never contacted or written to", async () => {
    await installFakeKubectl(kubeConfig("prod", REMOTE));
    const adapter = new KubernetesSandboxAdapter();

    expect((await adapter.available()).available).toBe(false);
    const failure = await adapter
      .create({ runId: "r1", sourceDir: directory })
      .then(() => "", (error: Error) => error.message);
    expect(failure).toContain("does not exist");

    const seen = await calls();
    expect(seen.some((call) => / (get|apply|exec|delete) /.test(call))).toBe(
      false,
    );
  });

  test("every call for a local cluster is pinned to its context", async () => {
    await installFakeKubectl(kubeConfig("minikube", LOCAL));
    const adapter = new KubernetesSandboxAdapter();

    expect((await adapter.available()).available).toBe(true);
    const sandbox = await adapter.create({ runId: "r2", sourceDir: directory });
    await sandbox.exec("true", { timeoutMs: 5_000 });
    await sandbox.destroy();

    const seen = await calls();
    expect(seen.some((call) => call.includes(" apply "))).toBe(true);
    expect(seen.some((call) => call.includes(" delete "))).toBe(true);
    expect(seen.every((call) => call.startsWith("--context minikube "))).toBe(
      true,
    );
  });
});
