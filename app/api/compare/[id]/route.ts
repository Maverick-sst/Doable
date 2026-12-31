import { NextResponse } from "next/server";
import { requireDbUser } from "@/lib/auth-user";
import { compareBranch } from "@/src/runtime/comparison";

/** A copied project next to the one it came from. */
export async function GET(
  _request: Request,
  { params }: { params: Promise<{ id: string }> },
) {
  const { user, error } = await requireDbUser();
  if (error) return error;
  const runs = await compareBranch((await params).id, user.id);
  if (!runs) {
    return NextResponse.json({ error: "There is nothing to compare" }, { status: 404 });
  }
  return NextResponse.json({ runs });
}
