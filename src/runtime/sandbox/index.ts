import { KubernetesSandboxAdapter } from "./kubernetes";
import { LocalSandboxAdapter } from "./local";
import type { SandboxAdapter } from "./types";

const REPROBE_MS = 60_000;

export type SandboxSelection =
  | { adapter: SandboxAdapter; reason?: undefined }
  | { adapter: null; reason: string };

let cached: { at: number; selection: SandboxSelection } | null = null;

function candidates(): SandboxAdapter[] {
  switch (process.env.SANDBOX_ADAPTER) {
    case "kubernetes":
      return [new KubernetesSandboxAdapter()];
    case "local":
      return [new LocalSandboxAdapter()];
    default:
      return [new KubernetesSandboxAdapter(), new LocalSandboxAdapter()];
  }
}

/**
 * The only sandbox selection point. A reachable cluster is preferred because
 * it isolates more; the local adapter covers a machine without one. The
 * answer is reused for a minute, since probing a stopped cluster is slow.
 */
export async function selectSandbox(): Promise<SandboxSelection> {
  if (process.env.SANDBOX_ENABLED === "false") {
    return { adapter: null, reason: "SANDBOX_ENABLED=false" };
  }
  if (cached && Date.now() - cached.at < REPROBE_MS) return cached.selection;

  const reasons: string[] = [];
  let selection: SandboxSelection | null = null;
  for (const adapter of candidates()) {
    const { available, reason } = await adapter.available();
    if (available) {
      selection = { adapter };
      break;
    }
    reasons.push(`${adapter.kind}: ${reason ?? "unavailable"}`);
  }
  selection ??= { adapter: null, reason: reasons.join("; ") };
  cached = { at: Date.now(), selection };
  return selection;
}

export type {
  PackagePlan,
  PreviewPlan,
  SandboxAdapter,
  SandboxAvailability,
  SandboxCreateOptions,
  SandboxExecResult,
  SandboxHandle,
  SandboxPreview,
} from "./types";
export { planVerification, PREVIEW_PORT } from "./commands";
export { SandboxError } from "./errors";
export { intFromEnv, shellQuote } from "./shared";
