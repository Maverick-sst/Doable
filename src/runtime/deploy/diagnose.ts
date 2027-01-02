import {
  DeploymentStatus,
  NodeStatus,
  NodeType,
  WorkflowStatus,
  WorkflowType,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { AGENT_REGISTRY } from "@/src/cognition/agent-registry";
import { executeNode } from "@/src/cognition/node-executor";
import {
  DeployDiagnosisSchema,
  type DeployDiagnosis,
} from "@/src/cognition/types/artifact-validators";
import { finishSideExecution } from "@/src/runtime/state/transitions";
import { readWorkspaceFile } from "@/src/runtime/workspace";
import { applyConfigChange, retryStage, type DeployStage } from "./config";
import { deployConfig, deployStages } from "./index";

async function askDeployer(input: {
  projectId: string;
  userId: string;
  prompt: string;
}): Promise<DeployDiagnosis | null> {
  const nodeConfig = AGENT_REGISTRY[NodeType.DEPLOYER];
  if (!nodeConfig) throw new Error("The deployer is not registered");
  const workflow = await prisma.workflow.create({
    data: {
      projectId: input.projectId,
      type: WorkflowType.DEPLOYMENT,
      status: WorkflowStatus.RUNNING,
    },
  });
  const execution = await prisma.execution.create({
    data: { workflowId: workflow.id },
  });
  const node = await prisma.node.create({
    data: {
      executionId: execution.id,
      type: NodeType.DEPLOYER,
      status: NodeStatus.CREATED,
      order: 1,
    },
  });
  const identity = { workflowId: workflow.id, executionId: execution.id };
  try {
    const { artifactId } = await executeNode({
      ...identity,
      projectId: input.projectId,
      userId: input.userId,
      nodeId: node.id,
      prompt: input.prompt,
      nodeConfig,
      attempt: 1,
    });
    await finishSideExecution({ ...identity, outcome: "COMPLETED" });
    const artifact = artifactId
      ? await prisma.artifact.findUnique({ where: { id: artifactId } })
      : null;
    return DeployDiagnosisSchema.safeParse(artifact?.content).data ?? null;
  } catch {
    // Without a diagnosis the stage log still says what failed.
    await finishSideExecution({ ...identity, nodeId: node.id, outcome: "FAILED" });
    return null;
  }
}

/**
 * Finds out why a stage failed. A configuration fault is fixed here and
 * retried. A code fault is only described: the user approved these exact
 * bytes, so changing them needs a new change, a new check and a new approval.
 */
export async function diagnoseDeployment(
  deploymentId: string,
  stage: DeployStage,
): Promise<{ retryFrom: DeployStage | null }> {
  const deployment = await prisma.deployment.findUnique({
    where: { id: deploymentId },
    include: { project: { select: { userId: true } } },
  });
  // The project was deleted in the meantime.
  if (!deployment) return { retryFrom: null };
  // Only these stages run the app's own code or configuration, and an earlier
  // release already proved that both work.
  const diagnosable = stage === "build" || stage === "verify";
  if (
    deployment.status !== DeploymentStatus.RUNNING ||
    deployment.releaseId !== deployment.id ||
    !diagnosable
  ) {
    return { retryFrom: null };
  }

  const config = deployConfig(deployment);
  const packageJson = await readWorkspaceFile(
    deployment.projectId,
    "package.json",
  ).catch(() => "(unavailable)");
  const diagnosis = await askDeployer({
    projectId: deployment.projectId,
    userId: deployment.project.userId,
    prompt:
      `## Failed stage\n${stage}\n\n` +
      `## Stage log\n${deployStages(deployment).at(-1)?.output ?? "(empty)"}\n\n` +
      `## Deployment configuration\n${JSON.stringify(config, null, 2)}\n\n` +
      `## package.json\n${packageJson}`,
  });
  if (!diagnosis) return { retryFrom: null };

  const fixable = diagnosis.owner === "config";
  await prisma.deployment.update({
    where: { id: deploymentId },
    data: {
      faultOwner: diagnosis.owner,
      failureReason: [diagnosis.rootCause, diagnosis.suggestedChange]
        .filter(Boolean)
        .join("\n"),
      ...(fixable ? { config: applyConfigChange(config, diagnosis.config) } : {}),
    },
  });
  return { retryFrom: fixable ? retryStage(stage) : null };
}
