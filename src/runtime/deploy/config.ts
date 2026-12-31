import { z } from "zod";
import { DeployConfigChangeSchema } from "@/src/cognition/types/artifact-validators";
import { planVerification } from "@/src/runtime/sandbox";
import type { WorkspaceSnapshotFile } from "@/src/runtime/workspace";

export const DEPLOY_STAGES = [
  "source",
  "build",
  "provision",
  "deploy",
  "verify",
  "publish",
] as const;
export type DeployStage = (typeof DEPLOY_STAGES)[number];

export const StageRecordSchema = z.object({
  name: z.enum(DEPLOY_STAGES),
  status: z.enum(["running", "passed", "failed", "skipped"]),
  output: z.string(),
  startedAt: z.string(),
  durationMs: z.number(),
});
export type StageRecord = z.infer<typeof StageRecordSchema>;

/** How a snapshot is built and run. The deployer may change it; not the code. */
export const DeployConfigSchema = z.object({
  install: z.string(),
  build: z.string().nullable(),
  start: z.string(),
  port: z.number().int(),
  healthPath: z.string(),
  env: z.record(z.string(), z.string()),
});
export type DeployConfig = z.infer<typeof DeployConfigSchema>;
export type DeployConfigChange = z.infer<typeof DeployConfigChangeSchema>;

/** Null when the project has nothing that can be served. */
export function planDeployment(
  files: WorkspaceSnapshotFile[],
): DeployConfig | null {
  const packageFile = files.find((file) => file.path === "package.json");
  if (!packageFile) return null;
  let pkg: Parameters<typeof planVerification>[0];
  try {
    pkg = JSON.parse(packageFile.content.toString("utf8")) as typeof pkg;
  } catch {
    return null;
  }
  // The same commands verification ran, so what was checked is what is served.
  const plan = planVerification(pkg, files.map((file) => file.path));
  if (!plan.preview) return null;
  return {
    install: plan.install,
    build: plan.build,
    start: plan.preview.command,
    port: plan.preview.port,
    healthPath: "/",
    env: { NODE_ENV: "production" },
  };
}

export function applyConfigChange(
  config: DeployConfig,
  change: DeployConfigChange,
): DeployConfig {
  const { env, ...rest } = change;
  return { ...config, ...rest, env: { ...config.env, ...env } };
}

/** A failed build must be repeated; later stages can reuse its result. */
export function retryStage(failed: DeployStage): DeployStage {
  return failed === "build" ? "build" : "deploy";
}
