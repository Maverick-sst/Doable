import { NextResponse } from "next/server";
import { requireDbUser } from "@/lib/auth-user";
import { listSkills, skillFolders } from "@/src/runtime/skills";

export async function GET() {
  const { error } = await requireDbUser();
  if (error) return error;
  const skills = await listSkills();
  return NextResponse.json({
    folder: skillFolders()[0],
    skills: skills.map(({ name, description }) => ({ name, description })),
  });
}
