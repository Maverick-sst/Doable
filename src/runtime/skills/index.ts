/**
 * Skills: instructions the user keeps in folders with a `SKILL.md`, the format
 * other agents use. Agents see the names and descriptions, and load the text
 * only when a task calls for it.
 */
import { mkdir, readFile, readdir, realpath, rename, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { getDoableHome } from "@/src/runtime/workspace";
import type { ToolDefinition } from "@/src/providers";

export const SKILL_TOOL = "load_skill";

const MAX_SKILLS = 500;
const MAX_DESCRIPTION_CHARS = 400;
const MAX_FILE_BYTES = 60_000;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface Skill {
  name: string;
  description: string;
  folder: string;
}

/** Where other agents keep skills in this format. Used once the user says so. */
const SOURCES = [
  { id: "claude-code", label: "Claude Code", folder: ".claude/skills" },
  { id: "opencode", label: "opencode", folder: ".config/opencode/skills" },
  { id: "agents", label: "Codex and others", folder: ".agents/skills" },
];

const SettingsSchema = z.object({
  disabled: z.array(z.string()).default([]),
  sources: z.array(z.string()).default([]),
});
type Settings = z.infer<typeof SettingsSchema>;

/** Safe to show to the user. */
export class SkillError extends Error {}

const settingsPath = (): string => path.join(getDoableHome(), "skills.json");

async function readSettings(): Promise<Settings> {
  const content = await readFile(settingsPath(), "utf8").catch(() => "{}");
  try {
    return SettingsSchema.parse(JSON.parse(content));
  } catch {
    return { disabled: [], sources: [] };
  }
}

async function change(
  key: keyof Settings,
  value: string,
  present: boolean,
): Promise<void> {
  const settings = await readSettings();
  const rest = settings[key].filter((item) => item !== value);
  const next = { ...settings, [key]: present ? [...rest, value] : rest };
  await mkdir(getDoableHome(), { recursive: true });
  const temporary = `${settingsPath()}.${process.pid}`;
  await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`);
  await rename(temporary, settingsPath());
}

export function ownSkillFolder(): string {
  return path.join(getDoableHome(), "skills");
}

const sourceFolder = (folder: string): string => path.join(homedir(), folder);

/** The first folder wins when two skills share a name. */
function skillFolders(sources: string[]): string[] {
  const extra = (process.env.SKILLS_DIRS ?? "").split(path.delimiter).filter(Boolean);
  return [
    ownSkillFolder(),
    ...extra.map((folder) => path.resolve(folder)),
    ...SOURCES.filter(({ id }) => sources.includes(id)).map(({ folder }) => sourceFolder(folder)),
  ];
}

/** Reads `name` and `description`, on one line or folded over several. */
export function parseSkillHeader(text: string): { name?: string; description?: string } {
  const header = /^---\r?\n([\s\S]*?)\r?\n---/.exec(text)?.[1];
  if (!header) return {};
  const fields: Record<string, string> = {};
  let key = "";
  for (const line of header.split(/\r?\n/)) {
    const field = /^([\w-]+):\s*(.*)$/.exec(line);
    if (field) {
      key = field[1];
      fields[key] = /^[>|][+-]?$/.test(field[2]) ? "" : field[2];
    } else if (key && /^\s+\S/.test(line)) {
      fields[key] = `${fields[key]} ${line.trim()}`.trim();
    }
  }
  const clean = (value?: string): string | undefined =>
    (value?.startsWith("'") && value.endsWith("'")
      ? value.slice(1, -1).replaceAll("''", "'")
      : value?.replace(/^"([\s\S]*)"$/, "$1")
    )?.trim() || undefined;
  return { name: clean(fields.name), description: clean(fields.description) };
}

async function readSkill(folder: string): Promise<Skill | null> {
  try {
    const { name, description } = parseSkillHeader(
      await readFile(path.join(folder, "SKILL.md"), "utf8"),
    );
    const id = name ?? path.basename(folder);
    if (!description || !NAME.test(id)) return null;
    return { name: id, description: description.slice(0, MAX_DESCRIPTION_CHARS), folder };
  } catch {
    return null;
  }
}

async function skillsIn(folders: string[]): Promise<Skill[]> {
  const skills = new Map<string, Skill>();
  for (const root of folders) {
    const names = await readdir(root).catch(() => [] as string[]);
    const found = await Promise.all(names.sort().map((name) => readSkill(path.join(root, name))));
    for (const skill of found) {
      if (skill && !skills.has(skill.name)) skills.set(skill.name, skill);
    }
  }
  return [...skills.values()].slice(0, MAX_SKILLS);
}

/** The skills agents may use. */
export async function listSkills(): Promise<Skill[]> {
  const { disabled, sources } = await readSettings();
  const skills = await skillsIn(skillFolders(sources));
  return skills.filter((skill) => !disabled.includes(skill.name));
}

export interface SkillOverview {
  folder: string;
  skills: { name: string; description: string; enabled: boolean }[];
  /** Other agents on this machine that have skills. */
  sources: { id: string; label: string; count: number; enabled: boolean }[];
}

export async function skillOverview(): Promise<SkillOverview> {
  const settings = await readSettings();
  const skills = await skillsIn(skillFolders(settings.sources));
  const sources = await Promise.all(
    SOURCES.map(async ({ id, label, folder }) => ({
      id,
      label,
      count: (await skillsIn([sourceFolder(folder)])).length,
      enabled: settings.sources.includes(id),
    })),
  );
  return {
    folder: ownSkillFolder(),
    skills: skills.map(({ name, description }) => ({
      name,
      description,
      enabled: !settings.disabled.includes(name),
    })),
    sources: sources.filter((source) => source.count > 0 || source.enabled),
  };
}

export async function setSkillEnabled(name: string, enabled: boolean): Promise<void> {
  await change("disabled", name, !enabled);
}

export async function setSkillSource(id: string, enabled: boolean): Promise<void> {
  if (!SOURCES.some((source) => source.id === id)) throw new SkillError("Unknown source");
  await change("sources", id, enabled);
}

export async function createSkill(input: {
  name: string;
  description: string;
  instructions: string;
}): Promise<void> {
  if (!NAME.test(input.name)) throw new SkillError("Use small letters, digits and hyphens");
  const folder = path.join(ownSkillFolder(), input.name);
  await mkdir(ownSkillFolder(), { recursive: true });
  try {
    await mkdir(folder);
  } catch {
    throw new SkillError("There is already a skill with this name");
  }
  const description = input.description.replace(/\s+/g, " ").trim().replaceAll("'", "''");
  await writeFile(
    path.join(folder, "SKILL.md"),
    `---\nname: ${input.name}\ndescription: '${description}'\n---\n\n${input.instructions.trim()}\n`,
  );
}

/** Skills called by name, as in "/house-style make the page calmer". */
export function requestedSkills(skills: Skill[], messages: string[]): string[] {
  const words = new Set(messages.flatMap((message) => message.split(/\s+/)));
  return skills.map((skill) => skill.name).filter((name) => words.has(`/${name}`));
}

/**
 * The list sits in the tool itself, so an agent without skills pays nothing.
 * With `unlisted`, agents search for skills instead of reading all of them.
 */
export function skillTool(
  skills: Skill[],
  requested: string[] = [],
  unlisted = false,
): ToolDefinition {
  const asked = requested.length
    ? `\nThe user asked for these by name, so load them first: ${requested.join(", ")}`
    : "";
  return {
    type: "function",
    function: {
      name: SKILL_TOOL,
      description:
        "Load instructions the user wrote for a kind of task. Load a skill before you " +
        "start on work it describes, then follow it. " +
        (unlisted
          ? "Search for skills with find_tools."
          : `Available skills:\n${skills
              .map((skill) => `- ${skill.name}: ${skill.description}`)
              .join("\n")}`) +
        asked,
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: {
            type: "string",
            ...(unlisted ? {} : { enum: skills.map((skill) => skill.name) }),
          },
          file: {
            type: "string",
            description: "Another file of the skill that its instructions mention",
          },
        },
        required: ["name"],
      },
    },
  };
}

export async function loadSkill(name: string, file = "SKILL.md"): Promise<string> {
  const skill = (await listSkills()).find((item) => item.name === name);
  if (!skill) return `Error: There is no skill named ${name}`;
  try {
    // Resolved first, so that neither `..` nor a link leads out of the skill.
    const root = await realpath(skill.folder);
    const target = await realpath(path.join(root, file));
    if (!target.startsWith(root + path.sep)) return "Error: That file is outside the skill";
    const { size } = await stat(target);
    if (size > MAX_FILE_BYTES) return "Error: That file is too large";
    return await readFile(target, "utf8");
  } catch {
    return `Error: The skill has no file ${file}`;
  }
}
