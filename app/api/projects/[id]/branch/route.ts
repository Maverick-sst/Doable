import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDbUser } from "@/lib/auth-user";
import { BranchError, branchProject } from "@/src/runtime/branch";
import { isSelectableModel } from "@/src/providers";
import { BuildNotReadyError } from "@/src/runtime/workflows/hcr/start-hcr-workflow";
import { BuildStartError, startBuild } from "@/src/temporal/runtime";

const BranchSchema = z.object({
  model: z.string().max(200).refine(isSelectableModel, "Not set up").nullish(),
  /** Builds the plan in both, when it has not been built yet. */
  buildBoth: z.string().trim().min(1).max(10_000).optional(),
});

/** Copies the project, optionally with another model. */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, error } = await requireDbUser();
  if (error) return error;
  const { id } = await params;
  const parsed = BranchSchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "Pick a model that is set up" }, { status: 400 });
  }
  const { model, buildBoth } = parsed.data;
  try {
    const branch = await branchProject({ projectId: id, userId: user.id, model: model ?? null });
    if (buildBoth && !branch.built) {
      for (const projectId of [id, branch.projectId]) {
        await startBuild({ projectId, userId: user.id, prompt: buildBoth });
      }
    }
    return NextResponse.json({ projectId: branch.projectId }, { status: 201 });
  } catch (cause) {
    if (cause instanceof BranchError || cause instanceof BuildNotReadyError) {
      return NextResponse.json({ error: cause.message }, { status: 409 });
    }
    if (cause instanceof BuildStartError) {
      return NextResponse.json({ error: cause.message }, { status: 503 });
    }
    console.error("Branch failed:", {
      projectId: id,
      message: cause instanceof Error ? cause.message : "unknown",
    });
    return NextResponse.json({ error: "Could not copy the project" }, { status: 500 });
  }
}
