import { NextResponse } from "next/server";
import { ProjectStatus } from "@prisma/client";
import { requireDbUser } from "@/lib/auth-user";
import { prisma } from "@/lib/prisma";
import { compactConversation, NothingToCompactError } from "@/src/runtime/compaction";

/** Replaces the older conversation with a summary, for the agents only. */
export async function POST(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, error } = await requireDbUser();
  if (error) return error;
  const { id } = await params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    select: { id: true, status: true, model: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  if (project.status === ProjectStatus.IN_PROGRESS) {
    return NextResponse.json({ error: "Wait until the build is done" }, { status: 409 });
  }
  try {
    return NextResponse.json({ messages: await compactConversation(id, project.model) });
  } catch (cause) {
    if (cause instanceof NothingToCompactError) {
      return NextResponse.json(
        { error: "This conversation is still short enough" },
        { status: 409 },
      );
    }
    console.error("Compaction failed:", { projectId: id });
    return NextResponse.json({ error: "The model did not answer. Try again." }, { status: 502 });
  }
}
