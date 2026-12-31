import {
  ArtifactType,
  MessagePhase,
  NodeStatus,
  NodeType,
  ProjectStatus,
  WorkflowType,
  WorkflowStatus,
  ExecutionStatus,
  VerificationStatus,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { hasFinishedBuild } from "./change-run";

export class BuildNotReadyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BuildNotReadyError";
  }
}

/** A report older than this belongs to a check that died. */
const CHECK_STALE_MS = 2 * 60 * 60 * 1000;

/** Repair and an engineer must never edit the same files at the same time. */
export async function assertNotBeingChecked(projectId: string): Promise<void> {
  const checking = await prisma.verificationReport.count({
    where: {
      projectId,
      status: VerificationStatus.RUNNING,
      createdAt: { gt: new Date(Date.now() - CHECK_STALE_MS) },
    },
  });
  if (checking > 0) {
    throw new BuildNotReadyError(
      "The app is being checked. Wait for the check to finish, then try again",
    );
  }
}

export interface StartHcrRunInput {
  projectId: string;
  userId: string;
  prompt: string;
}

export interface StartHcrRunResult {
  projectId: string;
  messageId: string;
  workflowId: string;
  executionId: string;
  nodeId: string;
}

/**
 * Durable product-state creation for one build attempt.
 *
 * The conditional project update is the one-active-build lock: two concurrent
 * requests cannot both move PENDING/IDLE to IN_PROGRESS. Message, workflow,
 * execution, node, and creation events commit atomically.
 */
export async function startHcrRun(
  input: StartHcrRunInput,
): Promise<StartHcrRunResult> {
  const discovery = await prisma.artifact.findFirst({
    where: { projectId: input.projectId, type: ArtifactType.DISCOVERY_REQUIREMENT },
    orderBy: { version: "desc" },
    select: { id: true },
  });

  if (!discovery) {
    throw new BuildNotReadyError(
      "No approved discovery requirements exist for this project",
    );
  }

  await assertNotBeingChecked(input.projectId);
  const firstNode = (await hasFinishedBuild(input.projectId))
    ? NodeType.CHANGE_PLANNER
    : NodeType.ARCHITECT;

  return prisma.$transaction(async (tx) => {
    const project = await tx.project.updateMany({
      where: {
        id: input.projectId,
        userId: input.userId,
        archivedAt: null,
        status: { in: [ProjectStatus.PENDING, ProjectStatus.IDLE] },
      },
      data: { status: ProjectStatus.IN_PROGRESS, failureReason: null },
    });

    if (project.count === 0) {
      throw new BuildNotReadyError(
        "Project is not ready to build or another build is already active",
      );
    }

    const workflow = await tx.workflow.create({
      data: {
        projectId: input.projectId,
        type: WorkflowType.HCR,
        status: WorkflowStatus.CREATED,
      },
    });

    const execution = await tx.execution.create({
      data: {
        workflowId: workflow.id,
        status: ExecutionStatus.CREATED,
      },
    });

    // Before the node: the timeline shows them in the order they were made.
    const message = await tx.message.create({
      data: {
        projectId: input.projectId,
        role: "USER",
        content: input.prompt,
        phase: MessagePhase.BUILD,
        workflowId: workflow.id,
        executionId: execution.id,
      },
    });

    const node = await tx.node.create({
      data: {
        executionId: execution.id,
        type: firstNode,
        status: NodeStatus.CREATED,
        order: 1,
      },
    });

    await tx.runtimeEvent.createMany({
      data: [
        {
          executionId: execution.id,
          type: "workflow.created",
          payload: { workflowId: workflow.id },
        },
        {
          executionId: execution.id,
          type: "execution.created",
          payload: { executionId: execution.id },
        },
        {
          executionId: execution.id,
          nodeId: node.id,
          type: "node.created",
          payload: { nodeId: node.id, type: firstNode, order: 1 },
        },
      ],
    });

    return {
      projectId: input.projectId,
      messageId: message.id,
      workflowId: workflow.id,
      executionId: execution.id,
      nodeId: node.id,
    };
  });
}