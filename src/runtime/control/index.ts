/**
 * What the user wants from a run that is already going: stop, hold, or take a
 * new instruction into account. Agents ask here between model calls.
 */
import { ExecutionStatus, NodeType, WorkflowStatus, WorkflowType } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export class RunCancelledError extends Error {
  constructor() {
    super("The run was stopped by the user");
    this.name = "RunCancelledError";
  }
}

export class NoRunningBuildError extends Error {
  constructor() {
    super("No build is running");
    this.name = "NoRunningBuildError";
  }
}

export interface SteeringNote {
  id: string;
  content: string;
}

/** True when the agent must hold; throws when the run was stopped. */
export async function mustHold(executionId: string): Promise<boolean> {
  const execution = await prisma.execution.findUnique({
    where: { id: executionId },
    select: { status: true, workflow: { select: { status: true } } },
  });
  if (!execution || execution.status === ExecutionStatus.CANCELLED) {
    throw new RunCancelledError();
  }
  return execution.workflow.status === WorkflowStatus.PAUSED;
}

export interface ActiveBuild {
  executionId: string;
  workflowId: string;
}

export async function findActiveBuild(projectId: string): Promise<ActiveBuild | null> {
  const execution = await prisma.execution.findFirst({
    where: {
      status: { in: [ExecutionStatus.CREATED, ExecutionStatus.RUNNING] },
      workflow: { projectId, type: WorkflowType.HCR },
    },
    orderBy: { createdAt: "desc" },
    select: { id: true, workflowId: true },
  });
  return execution && { executionId: execution.id, workflowId: execution.workflowId };
}

export async function addSteeringNote(projectId: string, content: string): Promise<string> {
  const build = await findActiveBuild(projectId);
  if (!build) throw new NoRunningBuildError();
  const message = await prisma.message.create({
    data: { projectId, role: "USER", content, steer: true, ...build },
    select: { id: true },
  });
  return message.id;
}

/**
 * Notes of the latest build. They hold for its later steps too, and for the
 * checks and repairs that follow it.
 */
export async function steeringNotes(projectId: string): Promise<SteeringNote[]> {
  const build = await prisma.workflow.findFirst({
    where: { projectId, type: WorkflowType.HCR },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (!build) return [];
  return prisma.message.findMany({
    where: { projectId, workflowId: build.id, steer: true },
    orderBy: { createdAt: "asc" },
    select: { id: true, content: true },
  });
}

export async function markNotesRead(ids: string[], reader: NodeType): Promise<void> {
  await prisma.message.updateMany({
    where: { id: { in: ids }, NOT: { readBy: { has: reader } } },
    data: { readBy: { push: reader } },
  });
}
