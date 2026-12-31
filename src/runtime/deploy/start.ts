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

/** The only place that hands an approved deployment to Temporal. */
export async function startDeployment(deployment: Deployment): Promise<void> {
  try {
    await getTemporalClient().workflow.start<typeof deployWorkflow>("deployWorkflow", {
      taskQueue: getTemporalTaskQueue(),
      workflowId: `deploy-${deployment.id}`,
      workflowExecutionTimeout: DEPLOY_WORKFLOW_TIMEOUT,
      args: [{ deploymentId: deployment.id }],
    });
  } catch {
    const error = new DeployStartError();
    await failDeployment(deployment.id, error.message);
    throw error;
  }
}
