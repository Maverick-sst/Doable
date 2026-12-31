import { NextResponse } from "next/server";
import { requireDbUser } from "@/lib/auth-user";
import { listSelectableModels, routingSnapshot } from "@/src/providers";

/** Models that can be picked right now. */
export async function GET() {
  const { error } = await requireDbUser();
  if (error) return error;
  return NextResponse.json({
    current: routingSnapshot().modelId,
    models: await listSelectableModels(),
  });
}
