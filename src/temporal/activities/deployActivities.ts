import {
  failDeployment,
  removeIfDeleted,
  runDeployStage,
  type DeploymentRef,
} from "@/src/runtime/deploy";
import { diagnoseDeployment } from "@/src/runtime/deploy/diagnose";
import type { DeployStage } from "@/src/runtime/deploy/config";
import { withHeartbeat } from "./heartbeat";

export async function runDeployStageActivity(
  input: DeploymentRef & { stage: DeployStage },
): Promise<{ ok: boolean }> {
  return withHeartbeat("deploy", () =>
    runDeployStage(input, input.stage),
  );
}

export async function diagnoseDeploymentActivity(input: {
  deploymentId: string;
  stage: DeployStage;
}): Promise<{ retryFrom: DeployStage | null }> {
  return withHeartbeat("deploy-diagnosis", () =>
    diagnoseDeployment(input.deploymentId, input.stage),
  );
}

export async function failDeploymentActivity(
  input: DeploymentRef & { reason: string },
): Promise<void> {
  await failDeployment(input.deploymentId, input.reason);
  // Last of all steps, so this also covers a worker that crashed on the way.
  await removeIfDeleted(input);
}
