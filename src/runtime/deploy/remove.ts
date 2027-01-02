import { DeploymentStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { removeDeployments } from "./index";
import { cancelDeployment } from "./start";

/**
 * Deletes a project and everything of it that runs on this machine. False when
 * the user has no such project.
 *
 * The row goes first. From then on a worker that is deploying the project
 * removes whatever it still starts, see `removeIfDeleted`.
 */
export async function deleteProject(projectId: string, userId: string): Promise<boolean> {
  const deployments = await prisma.deployment.findMany({
    where: { projectId, project: { userId } },
    select: { id: true, releaseId: true, status: true },
  });
  const { count } = await prisma.project.deleteMany({ where: { id: projectId, userId } });
  if (count === 0) return false;

  const running = deployments.filter((item) => item.status === DeploymentStatus.RUNNING);
  await Promise.all(running.map((item) => cancelDeployment(item.id)));
  const releases = [...new Set(deployments.map((item) => item.releaseId))];
  await removeDeployments(projectId, releases);
  return true;
}
