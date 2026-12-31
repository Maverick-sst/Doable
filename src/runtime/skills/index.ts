/**
 * Skills: instructions the user keeps in folders with a `SKILL.md`, the format
 * other agents use. Agents see the names and descriptions, and load the text
 * only when a task calls for it.
 */
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";
import { getDoableHome } from "@/src/runtime/workspace";
import type { ToolDefinition } from "@/src/providers";

export const SKILL_TOOL = "load_skill";

const MAX_SKILLS = 50;
const MAX_DESCRIPTION_CHARS = 400;
const MAX_FILE_BYTES = 60_000;
const NAME = /^[a-z0-9][a-z0-9-]{0,63}$/;

export interface Skill {
  name: string;
  description: string;
  folder: string;
}

/** The first folder wins when two skills share a name. */
export function skillFolders(): string[] {
  const extra = (process.env.SKILLS_DIRS ?? "").split(path.delimiter).filter(Boolean);
  return [path.join(getDoableHome(), "skills"), ...extra.map((folder) => path.resolve(folder))];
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
    value?.replace(/^(["'])([\s\S]*)\1$/, "$2").trim() || undefined;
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

export async function listSkills(): Promise<Skill[]> {
  const skills = new Map<string, Skill>();
  for (const root of skillFolders()) {
    const names = await readdir(root).catch(() => [] as string[]);
    const found = await Promise.all(names.sort().map((name) => readSkill(path.join(root, name))));
    for (const skill of found) {
      if (skill && !skills.has(skill.name)) skills.set(skill.name, skill);
    }
  }
  return [...skills.values()].slice(0, MAX_SKILLS);
}

/** The list sits in the tool itself, so an agent without skills pays nothing. */
export function skillTool(skills: Skill[]): ToolDefinition {
  return {
    type: "function",
    function: {
      name: SKILL_TOOL,
      description:
        "Load instructions the user wrote for a kind of task. Load a skill before you " +
        "start on work it describes, then follow it. Available skills:\n" +
        skills.map((skill) => `- ${skill.name}: ${skill.description}`).join("\n"),
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          name: { type: "string", enum: skills.map((skill) => skill.name) },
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
