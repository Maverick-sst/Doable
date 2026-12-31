import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDbUser } from "@/lib/auth-user";
import { prisma } from "@/lib/prisma";
import { findActiveBuild } from "@/src/runtime/control";
import { BuildStartError, continueBuild, pauseBuild } from "@/src/temporal/runtime";

const PauseRequestSchema = z.object({ paused: z.boolean() });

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
  const parsed = PauseRequestSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "paused must be true or false" }, { status: 400 });
  }

  const build = await findActiveBuild(project.id);
  const { paused } = parsed.data;
  try {
    const changed =
      build !== null &&
      (await (paused ? pauseBuild : continueBuild)({ projectId: project.id, ...build }));
    return changed
      ? NextResponse.json({ paused })
      : NextResponse.json(
          { error: paused ? "No build is running" : "The build is not paused" },
          { status: 409 },
        );
  } catch (cause) {
    if (cause instanceof BuildStartError) {
      return NextResponse.json({ error: cause.message }, { status: 503 });
    }
    throw cause;
  }
}
