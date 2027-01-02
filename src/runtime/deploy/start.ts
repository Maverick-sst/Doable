import type { Deployment } from "@prisma/client";
import { getTemporalClient, getTemporalTaskQueue } from "@/src/temporal/client";
import type { deployWorkflow } from "@/src/temporal/workflows/deployWorkflow";
import { DEPLOY_WORKFLOW_TIMEOUT } from "@/src/temporal/workflow-timeouts";
import { failDeployment } from "./index";

export class DeployStartError extends Error {
  constructor() {
    super("The worker is unavailable. Start Temporal and the worker, then retry");
    this.name = "DeployStartError";
  }
}

const CANCEL_TIMEOUT_MS = 3_000;

const workflowId = (deploymentId: string): string => `deploy-${deploymentId}`;

/** The only place that hands an approved deployment to Temporal. */
export async function startDeployment(deployment: Deployment): Promise<void> {
  try {
    await getTemporalClient().workflow.start<typeof deployWorkflow>("deployWorkflow", {
      taskQueue: getTemporalTaskQueue(),
      workflowId: workflowId(deployment.id),
      workflowExecutionTimeout: DEPLOY_WORKFLOW_TIMEOUT,
      args: [
        {
          deploymentId: deployment.id,
          projectId: deployment.projectId,
          releaseId: deployment.releaseId,
        },
      ],
    });
  } catch {
    const error = new DeployStartError();
    await failDeployment(deployment.id, error.message);
    throw error;
  }
}

/**
 * Asks a deployment to stop, and does not wait for it. False when Temporal gave
 * no answer in time: the worker then notices by itself that the project is gone.
 */
export async function cancelDeployment(deploymentId: string): Promise<boolean> {
  const handle = getTemporalClient().workflow.getHandle(workflowId(deploymentId));
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((resolve) => {
    timer = setTimeout(() => resolve(false), CANCEL_TIMEOUT_MS);
  });
  const cancelled = handle.cancel().then(
    () => true,
    () => false,
  );
  return Promise.race([cancelled, late]).finally(() => clearTimeout(timer));
}
