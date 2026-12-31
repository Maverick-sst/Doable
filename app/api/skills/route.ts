import { NextResponse } from "next/server";
import { z } from "zod";
import { requireDbUser } from "@/lib/auth-user";
import { getAuthMode } from "@/src/auth";
import {
  createSkill,
  setSkillEnabled,
  setSkillSource,
  SkillError,
  skillOverview,
} from "@/src/runtime/skills";

const Name = z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Use small letters, digits and hyphens");
const CreateSchema = z.object({
  name: Name,
  description: z.string().trim().min(1).max(400),
  instructions: z.string().trim().min(1).max(40_000),
});
const ChangeSchema = z.union([
  z.object({ name: Name, enabled: z.boolean() }),
  z.object({ source: z.string().max(40), enabled: z.boolean() }),
]);

async function change<T>(
  request: Request,
  schema: z.ZodType<T>,
  act: (body: T) => Promise<void>,
): Promise<Response> {
  const { error } = await requireDbUser();
  if (error) return error;
  if (getAuthMode() !== "local") {
    return NextResponse.json({ error: "Only available in local mode" }, { status: 403 });
  }
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Check what you entered" },
      { status: 400 },
    );
  }
  try {
    await act(parsed.data);
  } catch (cause) {
    if (!(cause instanceof SkillError)) throw cause;
    return NextResponse.json({ error: cause.message }, { status: 400 });
  }
  return NextResponse.json(await skillOverview());
}

export async function GET() {
  const { error } = await requireDbUser();
  if (error) return error;
  return NextResponse.json(await skillOverview());
}

export async function POST(request: Request) {
  return change(request, CreateSchema, createSkill);
}

export async function PATCH(request: Request) {
  return change(request, ChangeSchema, (body) =>
    "source" in body
      ? setSkillSource(body.source, body.enabled)
      : setSkillEnabled(body.name, body.enabled),
  );
}
