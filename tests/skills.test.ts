import { mkdir, mkdtemp, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  createSkill,
  listSkills,
  loadSkill,
  parseSkillHeader,
  requestedSkills,
  setSkillEnabled,
  skillOverview,
  skillTool,
} from "@/src/runtime/skills";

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

test("a skill written in the app reads back as it was typed, once", async () => {
  const skill = { name: "tone", description: "Our user's tone: calm", instructions: "Be brief." };
  await createSkill(skill);
  expect((await listSkills()).map((item) => item.description)).toEqual([skill.description]);
  expect(await loadSkill("tone")).toContain("Be brief.");
  const failure = (input: typeof skill): Promise<string> =>
    createSkill(input).then(() => "none", (error: Error) => error.message);
  expect(await failure(skill)).toContain("already");
  expect(await failure({ ...skill, name: "../out" })).toContain("small letters");
});

test("a skill that is off is shown to the user but not to agents", async () => {
  await add("forms", "---\nname: forms\ndescription: Forms\n---\nBody");
  await setSkillEnabled("forms", false);
  expect(await listSkills()).toEqual([]);
  expect(await loadSkill("forms")).toContain("Error:");
  expect((await skillOverview()).skills).toEqual([
    { name: "forms", description: "Forms", enabled: false },
  ]);
  await setSkillEnabled("forms", true);
  expect(await listSkills()).toHaveLength(1);
});

test("calling a skill by name tells the agent to load it", async () => {
  await add("forms", "---\nname: forms\ndescription: Forms\n---\nBody");
  const skills = await listSkills();
  expect(requestedSkills(skills, ["/forms make a sign-up page"])).toEqual(["forms"]);
  expect(requestedSkills(skills, ["see /forms/index.html", "forms"])).toEqual([]);
  expect(skillTool(skills, ["forms"]).function.description).toContain("load them first: forms");
});
