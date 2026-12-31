import { NextResponse } from "next/server";
import { requireDbUser } from "@/lib/auth-user";
import { prisma } from "@/lib/prisma";
import { agentSteps } from "@/src/runtime/timeline";

/** Every step of one agent. The timeline carries only the latest. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; nodeId: string }> },
) {
  const { user, error } = await requireDbUser();
  if (error) return error;

  const { id, nodeId } = await params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    select: { id: true },
  });
  const steps = project ? await agentSteps(project.id, nodeId) : null;
  if (!steps) return NextResponse.json({ error: "Agent not found" }, { status: 404 });
  return NextResponse.json({ steps });
}
