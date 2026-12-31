import { ArtifactType, NodeType, ProjectStatus, WorkflowType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createArtifact } from "@/src/runtime/artifacts/create-artifact";

/** A project whose plan is ready to be built. */
export async function seedApprovedPlan(
  userId: string,
  name: string,
): Promise<string> {
  const project = await prisma.project.create({
    data: { name, userId, status: ProjectStatus.DISCOVERY },
  });
  await prisma.projectMemory.create({
    data: {
      projectId: project.id,
      domain: "FULL_STACK_APPLICATION",
      requirements: {},
      techStack: {},
      summary: "",
    },
  });
  const workflow = await prisma.workflow.create({
    data: { projectId: project.id, type: WorkflowType.DISCOVERY, status: "COMPLETED" },
  });
  const execution = await prisma.execution.create({
    data: { workflowId: workflow.id, status: "COMPLETED" },
  });
  const node = await prisma.node.create({
    data: {
      executionId: execution.id,
      type: NodeType.DISCOVERY,
      status: "COMPLETED",
      order: 1,
    },
  });
  await createArtifact({
    projectId: project.id,
    workflowId: workflow.id,
    executionId: execution.id,
    nodeId: node.id,
    type: ArtifactType.DISCOVERY_REQUIREMENT,
    producedBy: NodeType.DISCOVERY,
    validationStatus: "VALID",
    content: { projectIntent: { summary: "A drill" } },
  });
  await prisma.project.update({
    where: { id: project.id },
    data: { status: ProjectStatus.PENDING },
  });
  return project.id;
}
