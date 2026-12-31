/**
 * Copies a project as it stands: its conversation, documents, criteria and
 * files. Deployments, checks and GitHub links belong to the original only.
 */
import {
  ArtifactType,
  ExecutionStatus,
  ProjectStatus,
  WorkflowStatus,
  WorkflowType,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createArtifact } from "@/src/runtime/artifacts/create-artifact";
import { createProjectFile } from "@/src/runtime/files";
import { hasFinishedBuild } from "@/src/runtime/workflows/hcr/change-run";

const MAX_NAME_CHARS = 120;

/** Safe to show to the user. */
export class BranchError extends Error {}

export interface Branch {
  projectId: string;
  /** False while the copied plan still has to be built. */
  built: boolean;
}

export async function branchProject(input: {
  projectId: string;
  userId: string;
  /** Null keeps the original's. */
  model: string | null;
}): Promise<Branch> {
  const source = await prisma.project.findFirst({
    where: { id: input.projectId, userId: input.userId, archivedAt: null },
    include: { memory: true },
  });
  if (!source?.memory) throw new BranchError("Project not found");
  const { status } = source;
  if (status !== ProjectStatus.PENDING && status !== ProjectStatus.IDLE) {
    throw new BranchError("Finish the plan or the build first");
  }
  const built = await hasFinishedBuild(source.id);
  const model = input.model ?? source.model;
  // "openrouter:openai/gpt-4o" is shown as "gpt-4o", "ollama:qwen3:8b" as "qwen3:8b".
  const label = model ? model.slice(model.search(/[:/][^:/]*(:[^:/]*)?$/) + 1) : "copy";

  const branch = await prisma.project.create({
    data: {
      name: `${source.name.slice(0, MAX_NAME_CHARS - label.length - 3)} (${label})`,
      description: source.description,
      userId: input.userId,
      model,
      branchedFromId: source.id,
      // Nothing can start on it before everything has been copied.
      status: ProjectStatus.DISCOVERY,
    },
  });
  try {
    await copyInto(branch.id, source.id, built);
    const { domain, summary, requirements, techStack } = source.memory;
    await prisma.projectMemory.create({
      data: {
        projectId: branch.id,
        domain,
        summary,
        requirements: requirements ?? {},
        techStack: techStack ?? {},
      },
    });
    await prisma.project.update({
      where: { id: branch.id },
      data: { workspacePath: `projects/${branch.id}`, status },
    });
  } catch (error) {
    await prisma.project.delete({ where: { id: branch.id } }).catch(() => undefined);
    throw error;
  }
  return { projectId: branch.id, built };
}

async function copyInto(projectId: string, sourceId: string, built: boolean): Promise<void> {
  const [messages, artifacts, criteria, files] = await Promise.all([
    prisma.message.findMany({ where: { projectId: sourceId } }),
    prisma.artifact.findMany({
      where: {
        projectId: sourceId,
        // A change that never finished is not part of what the app is.
        OR: [
          { type: { not: ArtifactType.CHANGE_PLAN } },
          { workflow: { status: WorkflowStatus.COMPLETED } },
        ],
      },
      orderBy: { createdAt: "asc" },
    }),
    prisma.acceptanceCriterion.findMany({ where: { projectId: sourceId } }),
    prisma.file.findMany({
      where: { projectId: sourceId },
      select: { path: true, content: true },
    }),
  ]);
  // One finished workflow stands for the original's history.
  const workflow = await prisma.workflow.create({
    data: {
      projectId,
      type: built ? WorkflowType.HCR : WorkflowType.DISCOVERY,
      status: WorkflowStatus.COMPLETED,
      executions: { create: { status: ExecutionStatus.COMPLETED } },
    },
  });
  await prisma.message.createMany({
    data: messages.map(({ role, content, phase, summary, createdAt }) => ({
      projectId,
      role,
      content,
      phase,
      summary,
      createdAt,
    })),
  });
  for (const artifact of artifacts) {
    await createArtifact({
      projectId,
      workflowId: workflow.id,
      type: artifact.type,
      producedBy: artifact.producedBy,
      schemaVersion: artifact.schemaVersion,
      validationStatus: artifact.validationStatus as "VALID" | "INVALID" | "UNKNOWN",
      content: artifact.content as Record<string, unknown>,
    });
  }
  await prisma.acceptanceCriterion.createMany({
    data: criteria.map(({ key, position, feature, criterion, priority }) => ({
      projectId,
      key,
      position,
      feature,
      criterion,
      priority,
    })),
  });
  for (const file of files) await createProjectFile({ projectId, ...file });
}
