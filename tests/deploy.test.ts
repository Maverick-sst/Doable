import { describe, expect, test } from "bun:test";
import { DeployDiagnosisSchema } from "@/src/cognition/types/artifact-validators";
import {
  applyConfigChange,
  DEPLOY_STAGES,
  planDeployment,
  retryStage,
} from "@/src/runtime/deploy/config";
import type { WorkspaceSnapshotFile } from "@/src/runtime/workspace";

function file(path: string, content: string): WorkspaceSnapshotFile {
  return { path, content: Buffer.from(content), checksum: "x", size: content.length };
}

const app = file(
  "package.json",
  JSON.stringify({ scripts: { build: "b", start: "node s.js" } }),
);

describe("Deployment configuration", () => {
  test("comes from the project's own scripts", () => {
    const config = planDeployment([app]);
    expect(config?.build).toBe("npm run build");
    expect(config?.start).toBe("npm run start");
    expect(planDeployment([file("package.json", "{}")])).toBeNull();
    expect(planDeployment([file("package.json", "not json")])).toBeNull();
    expect(planDeployment([])).toBeNull();
  });

  test("a change keeps what it does not mention", () => {
    const config = planDeployment([app]);
    if (!config) throw new Error("expected a plan");
    const changed = applyConfigChange(config, { port: 5000, env: { MODE: "x" } });
    expect(changed.port).toBe(5000);
    expect(changed.start).toBe(config.start);
    expect(changed.env).toEqual({ NODE_ENV: "production", MODE: "x" });
  });

  test("only a failed build is built again", () => {
    expect(DEPLOY_STAGES.map(retryStage)).toEqual([
      "deploy", "build", "deploy", "deploy", "deploy", "deploy",
    ]);
  });
});

describe("Deployment diagnosis", () => {
  const valid = (input: Record<string, unknown>): boolean =>
    DeployDiagnosisSchema.safeParse({ rootCause: "r", ...input }).success;

  test("each owner must come with what that owner needs", () => {
    expect(valid({ owner: "platform" })).toBe(true);
    expect(valid({ owner: "config" })).toBe(false);
    expect(valid({ owner: "config", config: { port: 3000 } })).toBe(true);
    expect(valid({ owner: "code" })).toBe(false);
    expect(valid({ owner: "code", suggestedChange: "Listen on PORT" })).toBe(true);
  });

  test("rejects values that are not configuration", () => {
    const config = (value: Record<string, unknown>): boolean =>
      valid({ owner: "config", config: value });
    expect(config({ healthPath: "//example.com/" })).toBe(false);
    expect(config({ healthPath: "http://example.com/" })).toBe(false);
    expect(config({ port: 80 })).toBe(false);
    expect(config({ env: { "BAD NAME": "x" } })).toBe(false);
  });
});
