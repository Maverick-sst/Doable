import { NextResponse } from "next/server";
import type { Deployment } from "@prisma/client";
import { z } from "zod";
import { requireDbUser } from "@/lib/auth-user";
import { prisma } from "@/lib/prisma";
import {
  approveDeployment,
  approveRollback,
  DeployNotAllowedError,
  deployOverview,
  deployStages,
  stopDeployment,
} from "@/src/runtime/deploy";
import { DeployStartError, startDeployment } from "@/src/runtime/deploy/start";

const ActionSchema = z.discriminatedUnion("action", [
  // The hash the user saw, so approval covers exactly that version.
  z.object({
    action: z.literal("deploy"),
    snapshotHash: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z.object({ action: z.literal("restore"), deploymentId: z.string().min(1).max(64) }),
  z.object({ action: z.literal("stop") }),
]);

type Params = { params: Promise<{ id: string }> };

async function ownsProject(projectId: string, userId: string): Promise<boolean> {
  const count = await prisma.project.count({
    where: { id: projectId, userId, archivedAt: null },
  });
  return count > 0;
}

function present(deployment: Deployment): Record<string, unknown> {
  const { id, status, snapshotHash, url, faultOwner, failureReason, createdAt } = deployment;
  return {
    id, status, snapshotHash, url, faultOwner, failureReason, createdAt,
    isRestore: deployment.releaseId !== id,
    stages: deployStages(deployment),
  };
}

export async function GET(_request: Request, { params }: Params) {
  const { user, error } = await requireDbUser();
  if (error) return error;
  const { id } = await params;
  if (!(await ownsProject(id, user.id))) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  const { candidate, live, deployments } = await deployOverview(id);
  return NextResponse.json({
    candidate,
    live: live ? present(live) : null,
    deployments: deployments.map((item) => ({
      ...present(item),
      canRestore: item.canRestore,
    })),
  });
}

export async function POST(request: Request, { params }: Params) {
  const { user, error } = await requireDbUser();
  if (error) return error;
  const { id } = await params;
  if (!(await ownsProject(id, user.id))) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  const body = ActionSchema.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: "Invalid request" }, { status: 400 });
  }

  try {
    if (body.data.action === "stop") {
      await stopDeployment(id);
      return NextResponse.json({ status: "stopped" });
    }
    const deployment =
      body.data.action === "deploy"
        ? await approveDeployment(id, body.data.snapshotHash)
        : await approveRollback(id, body.data.deploymentId);
    await startDeployment(deployment);
    return NextResponse.json({ deploymentId: deployment.id }, { status: 202 });
  } catch (cause) {
    if (cause instanceof DeployNotAllowedError) {
      return NextResponse.json({ error: cause.message }, { status: 409 });
    }
    if (cause instanceof DeployStartError) {
      return NextResponse.json({ error: cause.message }, { status: 503 });
    }
    return NextResponse.json({ error: "Could not deploy" }, { status: 500 });
  }
}
