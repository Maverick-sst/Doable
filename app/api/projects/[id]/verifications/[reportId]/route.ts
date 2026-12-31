import { NextResponse } from "next/server";
import { requireDbUser } from "@/lib/auth-user";
import { prisma } from "@/lib/prisma";
import { readVerification } from "@/src/runtime/verification";

/** One check with the output of its steps. The list leaves that out. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string; reportId: string }> },
) {
  const { user, error } = await requireDbUser();
  if (error) return error;

  const { id, reportId } = await params;
  const project = await prisma.project.findFirst({
    where: { id, userId: user.id },
    select: { id: true },
  });
  const verification = project ? await readVerification(project.id, reportId) : null;
  if (!verification) {
    return NextResponse.json({ error: "Check not found" }, { status: 404 });
  }
  return NextResponse.json({ verification });
}
