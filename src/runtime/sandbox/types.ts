/**
 * Disposable sandbox seam. Verification, repair and agent checks depend on
 * this interface only; Kubernetes and local bubblewrap are its adapters.
 */

export type PackageManager = "npm" | "pnpm" | "yarn" | "bun";

export interface PackageJsonShape {
  scripts?: Record<string, string>;
  packageManager?: string;
}

export type PreviewPlan =
  | { kind: "script"; command: string; port: number }
  | { kind: "static"; command: string; port: number }
  | null;

export interface PackagePlan {
  packageManager: PackageManager;
  install: string;
  build: string | null;
  test: string | null;
  preview: PreviewPlan;
}

export interface SandboxAvailability {
  available: boolean;
  reason?: string;
}

export interface SandboxCreateOptions {
  /** Short stable suffix used in the namespace/pod name. */
  runId: string;
  /** Host directory whose contents become /workspace. */
  sourceDir: string;
}

export interface SandboxExecOptions {
  timeoutMs: number;
  env?: Record<string, string>;
  /** Ends the command early. Only the local adapter does so yet. */
  signal?: AbortSignal;
}

export interface SandboxExecResult {
  exitCode: number;
  output: string;
  timedOut: boolean;
  durationMs: number;
}

export interface SandboxPreview {
  url: string;
  /** Stops the port-forward, not the in-pod server. */
  stop(): Promise<void>;
}

export interface SandboxHandle {
  id: string;
  /** Adapter-specific facts recorded as evidence. */
  details: Record<string, string>;
  exec(command: string, options: SandboxExecOptions): Promise<SandboxExecResult>;
  /** Copies a host directory over /workspace, keeping other files there. */
  copyIn(sourceDir: string): Promise<void>;
  startPreview(plan: PreviewPlan, timeoutMs: number): Promise<SandboxPreview | null>;
  destroy(): Promise<void>;
}

export interface SandboxAdapter {
  readonly kind: string;
  available(): Promise<SandboxAvailability>;
  create(options: SandboxCreateOptions): Promise<SandboxHandle>;
}
