import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDbUser } from "@/lib/auth-user";
import { prisma } from "@/lib/prisma";
import { addSteeringNote, NoRunningBuildError } from "@/src/runtime/control";

const SteerRequestSchema = z.object({ text: z.string().trim().min(1).max(4_000) });

/** An instruction for the agents that are working right now. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, error } = await requireDbUser();
  if (error) return error;
  const { id } = await params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    select: { id: true },
  });
  if (!project) {
    return NextResponse.json({ error: "Project not found" }, { status: 404 });
  }
  const parsed = SteerRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Write up to 4,000 characters" }, { status: 400 });
  }
  try {
    const messageId = await addSteeringNote(project.id, parsed.data.text);
    return NextResponse.json({ messageId }, { status: 201 });
  } catch (cause) {
    if (cause instanceof NoRunningBuildError) {
      return NextResponse.json(
        { error: "The build just finished. Send this as a change instead." },
        { status: 409 },
      );
    }
    throw cause;
  }
}
