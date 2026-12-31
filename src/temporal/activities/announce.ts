import type { ActivityInterceptorsFactory } from "@temporalio/worker";
import { prisma } from "@/lib/prisma";
import { runInProject } from "@/src/runtime/live";

async function projectOf(input: unknown): Promise<string | null> {
  if (!input || typeof input !== "object") return null;
  if ("projectId" in input && typeof input.projectId === "string") return input.projectId;
  if ("deploymentId" in input && typeof input.deploymentId === "string") {
    const deployment = await prisma.deployment.findUnique({
      where: { id: input.deploymentId },
      select: { projectId: true },
    });
    return deployment?.projectId ?? null;
  }
  return null;
}

/** Whatever an activity writes shows up on open pages of its project. */
export const announceChanges: ActivityInterceptorsFactory = () => ({
  inbound: {
    async execute(input, next) {
      const projectId = await projectOf(input.args[0]);
      return projectId ? runInProject(projectId, () => next(input)) : next(input);
    },
  },
});
