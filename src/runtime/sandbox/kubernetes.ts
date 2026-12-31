import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { checkSandboxCluster, withSandboxContext, type ClusterCheck } from "./cluster";
import {
  copyDirectoryIntoPod,
  kubectlBinary,
  runKubectl,
} from "./kubectl";
import { SandboxError } from "./errors";
import { intFromEnv, SANDBOX_ENV, shellQuote, waitForHttp } from "./shared";
import type {
  SandboxAdapter,
  SandboxAvailability,
  SandboxCreateOptions,
  SandboxExecOptions,
  SandboxExecResult,
  SandboxHandle,
  SandboxPreview,
  PreviewPlan,
} from "./types";

const CONTAINER_NAME = "workspace";
const POD_NAME = "workspace";
const READY_TIMEOUT_MS = 120_000;

function sandboxImage(): string {
  return process.env.SANDBOX_IMAGE ?? "doable-sandbox:latest";
}

function namespaceFor(runId: string): string {
  const safe = runId
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  return `doable-${safe || "run"}`;
}

function environmentPrefix(env: Record<string, string>): string {
  return Object.entries(env)
    .map(([key, value]) => `${key}=${shellQuote(value)}`)
    .join(" ");
}

function namespaceManifest(namespace: string, runId: string) {
  return {
    apiVersion: "v1",
    kind: "Namespace",
    metadata: {
      name: namespace,
      labels: { "app.kubernetes.io/part-of": "doable", "doable.ai/run": runId },
    },
  };
}

/**
 * Default-deny egress with only DNS and public HTTP(S) allowed. Cluster,
 * private, link-local, CGNAT, and loopback ranges are excluded so a generated
 * app cannot reach the host, the metadata service, or the local network.
 * Public internet is intentionally reachable for package installs.
 */
function networkPolicyManifest(namespace: string) {
  return {
    apiVersion: "networking.k8s.io/v1",
    kind: "NetworkPolicy",
    metadata: { name: "sandbox-egress", namespace },
    spec: {
      podSelector: {},
      policyTypes: ["Ingress", "Egress"],
      ingress: [],
      egress: [
        {
          to: [
            {
              namespaceSelector: {
                matchLabels: { "kubernetes.io/metadata.name": "kube-system" },
              },
              podSelector: { matchLabels: { "k8s-app": "kube-dns" } },
            },
          ],
          ports: [
            { protocol: "UDP", port: 53 },
            { protocol: "TCP", port: 53 },
          ],
        },
        {
          to: [
            {
              ipBlock: {
                cidr: "0.0.0.0/0",
                except: [
                  "10.0.0.0/8",
                  "100.64.0.0/10",
                  "127.0.0.0/8",
                  "169.254.0.0/16",
                  "172.16.0.0/12",
                  "192.168.0.0/16",
                ],
              },
            },
          ],
          ports: [
            { protocol: "TCP", port: 80 },
            { protocol: "TCP", port: 443 },
          ],
        },
      ],
    },
  };
}

function podManifest(namespace: string, runId: string) {
  const deadline = intFromEnv("SANDBOX_DEADLINE_SECONDS", 1_800);
  return {
    apiVersion: "v1",
    kind: "Pod",
    metadata: {
      name: POD_NAME,
      namespace,
      labels: { app: "doable-sandbox", "doable.ai/run": runId },
    },
    spec: {
      restartPolicy: "Never",
      automountServiceAccountToken: false,
      enableServiceLinks: false,
      terminationGracePeriodSeconds: 3,
      activeDeadlineSeconds: deadline,
      securityContext: {
        runAsNonRoot: true,
        runAsUser: 1000,
        runAsGroup: 1000,
        fsGroup: 1000,
        seccompProfile: { type: "RuntimeDefault" },
      },
      containers: [
        {
          name: CONTAINER_NAME,
          image: sandboxImage(),
          imagePullPolicy: "IfNotPresent",
          command: ["sleep", "infinity"],
          workingDir: "/workspace",
          env: Object.entries(SANDBOX_ENV).map(([name, value]) => ({ name, value })),
          ports: [{ name: "preview", containerPort: 4173 }],
          resources: {
            requests: { cpu: "100m", memory: "128Mi" },
            limits: {
              cpu: process.env.SANDBOX_CPU_LIMIT ?? "1",
              memory: process.env.SANDBOX_MEMORY_LIMIT ?? "1Gi",
            },
          },
          securityContext: {
            allowPrivilegeEscalation: false,
            readOnlyRootFilesystem: true,
            capabilities: { drop: ["ALL"] },
          },
          volumeMounts: [
            { name: "workspace", mountPath: "/workspace" },
            { name: "tmp", mountPath: "/tmp" },
            { name: "home", mountPath: "/home/sandbox" },
          ],
        },
      ],
      volumes: [
        { name: "workspace", emptyDir: { sizeLimit: "512Mi" } },
        { name: "tmp", emptyDir: { sizeLimit: "512Mi" } },
        { name: "home", emptyDir: { sizeLimit: "256Mi" } },
      ],
    },
  };
}

async function verifyCluster(): Promise<ClusterCheck> {
  const config = await runKubectl(["config", "view", "-o", "json"], {
    timeoutMs: 5_000,
  });
  if (config.code !== 0) {
    return { allowed: false, reason: "kubeconfig could not be read" };
  }
  return checkSandboxCluster(config.stdout);
}

async function applyManifest(
  manifest: unknown,
  timeoutMs: number,
): Promise<void> {
  const result = await runKubectl(["apply", "-f", "-"], {
    input: JSON.stringify(manifest),
    timeoutMs,
  });
  if (result.code !== 0) {
    throw new SandboxError(
      "apply_failed",
      `kubectl apply failed: ${(result.stderr || result.stdout).slice(0, 800)}`,
    );
  }
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (!address || typeof address === "string") {
        server.close();
        reject(new Error("Could not allocate a preview port"));
        return;
      }
      const { port } = address;
      server.close(() => resolve(port));
    });
  });
}

class KubernetesHandle implements SandboxHandle {
  readonly id: string;
  readonly details: Record<string, string>;
  private readonly namespace: string;
  private readonly podName = POD_NAME;
  private preview: SandboxPreview | null = null;

  constructor(id: string, namespace: string) {
    this.id = id;
    this.namespace = namespace;
    this.details = { namespace, pod: POD_NAME };
  }

  async exec(
    command: string,
    options: SandboxExecOptions,
  ): Promise<SandboxExecResult> {
    const prefix = environmentPrefix({ ...SANDBOX_ENV, ...options.env });
    const result = await runKubectl(
      [
        "exec",
        "-n",
        this.namespace,
        this.podName,
        "-c",
        CONTAINER_NAME,
        "--",
        "sh",
        "-lc",
        `${prefix} ${command}`,
      ],
      { timeoutMs: options.timeoutMs },
    );

    const output = [result.stdout, result.stderr]
      .filter((part) => part.trim().length > 0)
      .join("\n")
      .slice(0, KUBECTL_EXEC_OUTPUT_CAP);

    return {
      exitCode: result.code ?? (result.timedOut ? 124 : 1),
      output,
      timedOut: result.timedOut,
      durationMs: result.durationMs,
    };
  }

  async copyIn(sourceDir: string): Promise<void> {
    const copied = await copyDirectoryIntoPod({
      namespace: this.namespace,
      podName: this.podName,
      container: CONTAINER_NAME,
      sourceDir,
      destination: "/workspace",
      timeoutMs: 120_000,
    });
    if (copied.code !== 0) {
      throw new SandboxError(
        "copy_failed",
        `Could not copy the workspace into the sandbox: ${copied.stderr.slice(0, 800)}`,
      );
    }
  }

  async startPreview(
    plan: PreviewPlan,
    timeoutMs: number,
  ): Promise<SandboxPreview | null> {
    if (!plan) return null;

    const started = await this.exec(
      `nohup sh -lc ${shellQuote(plan.command)} >/tmp/doable-preview.log 2>&1 </dev/null & echo $!`,
      { timeoutMs: 15_000 },
    );
    if (started.exitCode !== 0) {
      throw new SandboxError(
        "preview_start_failed",
        `Preview server did not start: ${started.output.slice(0, 500)}`,
      );
    }

    const port = await getFreePort();
    const child = spawn(
      kubectlBinary(),
      withSandboxContext([
        "port-forward",
        "-n",
        this.namespace,
        `pod/${this.podName}`,
        `127.0.0.1:${port}:${plan.port}`,
      ]),
      { stdio: ["ignore", "pipe", "pipe"], env: process.env },
    );

    const url = `http://127.0.0.1:${port}/`;
    try {
      await waitForHttp(url, timeoutMs, () =>
        child.exitCode === null
          ? null
          : new SandboxError(
              "preview_forward_exited",
              `Preview port-forward exited (${child.exitCode})`,
            ),
      );
    } catch (error) {
      child.kill("SIGKILL");
      if (error instanceof SandboxError && error.code === "preview_unavailable") {
        const log = await this.exec("tail -c 4000 /tmp/doable-preview.log", {
          timeoutMs: 15_000,
        });
        throw new SandboxError(error.code, `${error.message}\n${log.output.trim()}`);
      }
      throw error;
    }

    const stop = async () => {
      child.kill("SIGTERM");
      await new Promise((resolve) => setTimeout(resolve, 300));
      if (child.exitCode === null) child.kill("SIGKILL");
    };

    this.preview = { url, stop };
    return this.preview;
  }

  async destroy(): Promise<void> {
    if (this.preview) {
      await this.preview.stop().catch(() => undefined);
      this.preview = null;
    }
    await runKubectl(
      [
        "delete",
        "namespace",
        this.namespace,
        "--ignore-not-found",
        "--wait=true",
        "--timeout=90s",
      ],
      { timeoutMs: 120_000 },
    ).catch(() => undefined);
  }
}

const KUBECTL_EXEC_OUTPUT_CAP = intFromEnv(
  "SANDBOX_OUTPUT_CAP_BYTES",
  200_000,
);

export class KubernetesSandboxAdapter implements SandboxAdapter {
  readonly kind = "kubernetes";

  async available(): Promise<SandboxAvailability> {
    if (process.env.SANDBOX_ENABLED === "false") {
      return { available: false, reason: "SANDBOX_ENABLED=false" };
    }

    const client = await runKubectl(["version", "--client", "-o", "json"], {
      timeoutMs: 5_000,
    });
    if (client.code !== 0) {
      return {
        available: false,
        reason: `kubectl is unavailable: ${(client.stderr || "not found").slice(0, 300)}`,
      };
    }

    const target = await verifyCluster();
    if (!target.allowed) return { available: false, reason: target.reason };

    const cluster = await runKubectl(["get", "namespaces"], {
      timeoutMs: 10_000,
    });
    if (cluster.code !== 0) {
      return {
        available: false,
        reason: `Kubernetes cluster is not reachable: ${(cluster.stderr || cluster.stdout).slice(0, 300)}`,
      };
    }

    return { available: true };
  }

  async create(options: SandboxCreateOptions): Promise<SandboxHandle> {
    // Checked again here so no caller can create resources by skipping
    // `available()`.
    const target = await verifyCluster();
    if (!target.allowed) throw new SandboxError("apply_failed", target.reason);

    const namespace = namespaceFor(options.runId);
    const handle = new KubernetesHandle(options.runId, namespace);

    try {
      await applyManifest(
        namespaceManifest(namespace, options.runId),
        30_000,
      );
      await applyManifest(networkPolicyManifest(namespace), 30_000);
      await applyManifest(podManifest(namespace, options.runId), 30_000);

      const ready = await runKubectl(
        [
          "wait",
          "--for=condition=Ready",
          `pod/${POD_NAME}`,
          "-n",
          namespace,
          `--timeout=${Math.round(READY_TIMEOUT_MS / 1000)}s`,
        ],
        { timeoutMs: READY_TIMEOUT_MS + 10_000 },
      );
      if (ready.code !== 0) {
        const pod = await runKubectl(
          ["get", "pod", POD_NAME, "-n", namespace, "-o", "json"],
          { timeoutMs: 10_000 },
        );
        throw new SandboxError(
          "pod_not_ready",
          `Sandbox pod did not become ready: ${(
            pod.stderr || ready.stderr || ready.stdout
          ).slice(0, 800)}`,
        );
      }

      await handle.copyIn(options.sourceDir);
      return handle;
    } catch (error) {
      await handle.destroy();
      throw error;
    }
  }
}
