import { isIP } from "node:net";

/** The README documents minikube, so it is the only implicit choice. */
const DEFAULT_KUBE_CONTEXT = "minikube";

const LOCAL_HOSTNAMES = new Set([
  "localhost",
  "kubernetes.docker.internal",
  "host.docker.internal",
]);

export type ClusterCheck = { allowed: true } | { allowed: false; reason: string };

export function sandboxKubeContext(): string {
  return process.env.SANDBOX_KUBE_CONTEXT?.trim() || DEFAULT_KUBE_CONTEXT;
}

/**
 * Pin every cluster call to the configured context. Falling back to kubectl's
 * current context would run generated code on whichever cluster the user last
 * selected, including a production one.
 */
export function withSandboxContext(args: readonly string[]): string[] {
  return ["--context", sandboxKubeContext(), ...args];
}

function isPrivateIPv4(host: string): boolean {
  const [a, b] = host.split(".").map(Number);
  return (
    a === 127 ||
    a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
  );
}

export function isLocalApiServer(server: string): boolean {
  let host: string;
  try {
    host = new URL(server).hostname.replace(/^\[|\]$/g, "").toLowerCase();
  } catch {
    return false;
  }
  if (LOCAL_HOSTNAMES.has(host) || host === "::1") return true;
  return isIP(host) === 4 && isPrivateIPv4(host);
}

interface KubeConfigShape {
  contexts?: Array<{ name?: string; context?: { cluster?: string } }> | null;
  clusters?: Array<{ name?: string; cluster?: { server?: string } }> | null;
}

/** Decide from `kubectl config view -o json`; never contacts the cluster. */
export function checkSandboxCluster(kubeConfigJson: string): ClusterCheck {
  const name = sandboxKubeContext();
  let config: KubeConfigShape;
  try {
    config = JSON.parse(kubeConfigJson) as KubeConfigShape;
  } catch {
    return { allowed: false, reason: "kubeconfig could not be read" };
  }

  const context = config.contexts?.find((entry) => entry.name === name);
  if (!context) {
    return {
      allowed: false,
      reason:
        `Kubernetes context "${name}" does not exist. Start the local cluster ` +
        "or set SANDBOX_KUBE_CONTEXT.",
    };
  }

  const server = config.clusters?.find(
    (entry) => entry.name === context.context?.cluster,
  )?.cluster?.server;
  if (server && isLocalApiServer(server)) return { allowed: true };
  if (process.env.SANDBOX_ALLOW_REMOTE_CLUSTER === "true") {
    return { allowed: true };
  }
  return {
    allowed: false,
    reason:
      `Kubernetes context "${name}" is not a local cluster. Set ` +
      "SANDBOX_ALLOW_REMOTE_CLUSTER=true to run generated code there.",
  };
}
