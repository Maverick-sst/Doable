import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { listSkills, loadSkill, parseSkillHeader } from "@/src/runtime/skills";

const home = process.env.DOABLE_HOME;
let root = "";

async function add(folder: string, content: string): Promise<string> {
  const target = path.join(root, "skills", folder);
  await mkdir(target, { recursive: true });
  await writeFile(path.join(target, "SKILL.md"), content);
  return target;
}

beforeEach(async () => {
  root = await mkdtemp(path.join(tmpdir(), "doable-skills-"));
  process.env.DOABLE_HOME = root;
});

afterEach(() => {
  if (home) process.env.DOABLE_HOME = home;
  else delete process.env.DOABLE_HOME;
});

test("reads one-line, quoted and folded descriptions", () => {
  expect(parseSkillHeader('---\nname: a\ndescription: "One: two"\n---\nBody')).toEqual({
    name: "a",
    description: "One: two",
  });
  expect(parseSkillHeader("---\nname: a\ndescription: >\n  One\n  two\nother: x\n---")).toEqual({
    name: "a",
    description: "One two",
  });
  expect(parseSkillHeader("No header")).toEqual({});
});

test("lists usable skills and loads them on demand", async () => {
  await add("forms", "---\nname: forms\ndescription: How we build forms\n---\nUse labels.");
  await add("nameless", "---\ndescription: Takes the folder's name\n---\nBody");
  await add("empty", "Nothing useful");
  expect((await listSkills()).map((skill) => skill.name)).toEqual(["forms", "nameless"]);
  expect(await loadSkill("forms")).toContain("Use labels.");
  expect(await loadSkill("nope")).toContain("Error:");
});

test("a skill can only hand out its own files", async () => {
  const folder = await add("forms", "---\nname: forms\ndescription: Forms\n---\nSee more.md");
  await writeFile(path.join(folder, "more.md"), "More");
  await writeFile(path.join(root, "secret.txt"), "secret");
  await symlink(path.join(root, "secret.txt"), path.join(folder, "link.txt"));
  expect(await loadSkill("forms", "more.md")).toBe("More");
  for (const file of ["../../secret.txt", "link.txt", "/etc/hostname", "."]) {
    expect(await loadSkill("forms", file)).toContain("Error:");
  }
});
