import {
  ActivityCancellationType,
  CancellationScope,
  proxyActivities,
} from "@temporalio/workflow";
import type { DeploymentRef } from "../../runtime/deploy";
import type { DeployStage } from "../../runtime/deploy/config";
import {
  DEPLOY_FAIL_ACTIVITY_TIMEOUT,
  DEPLOY_STAGE_ACTIVITY_TIMEOUT,
  HEARTBEAT_TIMEOUT,
  STRUCTURED_NODE_ACTIVITY_TIMEOUT,
} from "../workflow-timeouts";

/** Type-only imports above: workflow code cannot load the runtime modules. */
const STAGES: readonly DeployStage[] = [
  "source",
  "build",
  "provision",
  "deploy",
  "verify",
  "publish",
];
const MAX_CONFIG_FIXES = 2;

const { runDeployStageActivity } = proxyActivities<{
  runDeployStageActivity(
    input: DeploymentRef & { stage: DeployStage },
  ): Promise<{ ok: boolean }>;
}>({
  startToCloseTimeout: DEPLOY_STAGE_ACTIVITY_TIMEOUT,
  heartbeatTimeout: HEARTBEAT_TIMEOUT,
  // A stage that fails returns; only a crash or a broken machine retries.
  retry: { maximumAttempts: 3 },
  // The cleanup after a cancellation has to come after what the stage starts.
  cancellationType: ActivityCancellationType.WAIT_CANCELLATION_COMPLETED,
});

const { diagnoseDeploymentActivity } = proxyActivities<{
  diagnoseDeploymentActivity(input: {
    deploymentId: string;
    stage: DeployStage;
  }): Promise<{ retryFrom: DeployStage | null }>;
}>({
  startToCloseTimeout: STRUCTURED_NODE_ACTIVITY_TIMEOUT,
  heartbeatTimeout: HEARTBEAT_TIMEOUT,
  retry: { maximumAttempts: 1 },
});

const { failDeploymentActivity } = proxyActivities<{
  failDeploymentActivity(input: DeploymentRef & { reason: string }): Promise<void>;
}>({
  startToCloseTimeout: DEPLOY_FAIL_ACTIVITY_TIMEOUT,
  retry: { maximumAttempts: 5 },
});

async function runFrom(
  deployment: DeploymentRef,
  first: DeployStage,
): Promise<DeployStage | null> {
  for (const stage of STAGES.slice(STAGES.indexOf(first))) {
    const { ok } = await runDeployStageActivity({ ...deployment, stage });
    if (!ok) return stage;
  }
  return null;
}

/**
 * Six stages, each durable on its own. The live version is replaced only by
 * the last one, so every earlier failure leaves it serving.
 */
export async function deployWorkflow(
  deployment: DeploymentRef,
): Promise<{ live: boolean }> {
  const { deploymentId } = deployment;
  try {
    let failed = await runFrom(deployment, "source");
    for (let fix = 0; failed && fix < MAX_CONFIG_FIXES; fix += 1) {
      const { retryFrom } = await diagnoseDeploymentActivity({
        deploymentId,
        stage: failed,
      });
      if (!retryFrom) break;
      failed = await runFrom(deployment, retryFrom);
    }
    if (!failed) return { live: true };
    await failDeploymentActivity({
      ...deployment,
      reason: `The ${failed} stage failed`,
    });
    return { live: false };
  } catch (error) {
    // Also when it was cancelled, which is how a deleted project gets here.
    await CancellationScope.nonCancellable(() =>
      failDeploymentActivity({
        ...deployment,
        reason: "The deployment was interrupted. Try again",
      }),
    );
    throw error;
  }
}
