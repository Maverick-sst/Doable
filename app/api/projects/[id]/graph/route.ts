import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDbUser } from "@/lib/auth-user";
import { prisma } from "@/lib/prisma";
import { projectRunView } from "@/src/runtime/run-graph";

const RunId = z.string().min(1).max(64).optional();

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, error } = await requireDbUser();
  if (error) return error;

  const run = RunId.safeParse(new URL(request.url).searchParams.get("run") ?? undefined);
  if (!run.success) {
    return NextResponse.json({ error: "Invalid run" }, { status: 400 });
  }
  const { id } = await params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  return NextResponse.json(await projectRunView(project.id, run.data));
}
