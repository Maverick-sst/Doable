/**
 * Offers skills and plug-in tools to agents without filling their context. A
 * few are sent as they are. When there are many, agents get one tool to search
 * them and one to use what they found. The list of tools then stays the same
 * for the whole run, so providers can keep it cached and a restarted run sees
 * what it saw before.
 */
import type { ToolDefinition } from "@/src/providers";
import { mcpToolsForAgents } from "@/src/runtime/mcp/tools";
import { listSkills, SKILL_TOOL, skillTool, type Skill } from "@/src/runtime/skills";
import { rank } from "./rank";

export const FIND_TOOL = "find_tools";
export const USE_TOOL = "use_tool";

/** About 2,000 tokens for each kind, sent with every model call. */
const MAX_LISTED_CHARS = 8_000;
const MAX_FOUND = 5;

const fits = (value: unknown): boolean => JSON.stringify(value).length <= MAX_LISTED_CHARS;

/** `mcp__docs__search` belongs to the server `docs`. */
function serversOf(definitions: ToolDefinition[]): string[] {
  const names = definitions.map((tool) => tool.function.name.split("__")[1]);
  return [...new Set(names)].sort();
}

function findTool(contents: string[]): ToolDefinition {
  return {
    type: "function",
    function: {
      name: FIND_TOOL,
      description:
        "Search what the user connected, by what you want to do. Search before you start on " +
        `work that something here may help with. There are ${contents.join(" and ")}.`,
      parameters: {
        type: "object",
        additionalProperties: false,
        properties: {
          query: { type: "string", description: "A few words, such as: read library docs" },
        },
        required: ["query"],
      },
    },
  };
}

const useTool: ToolDefinition = {
  type: "function",
  function: {
    name: USE_TOOL,
    description: `Call a tool that ${FIND_TOOL} found, with the arguments it describes.`,
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: {
        name: { type: "string" },
        arguments: { type: "object", description: "As the tool's own parameters say" },
      },
      required: ["name", "arguments"],
    },
  },
};

export function offer(
  skills: Skill[],
  requested: string[],
  mcp: ToolDefinition[],
): ToolDefinition[] {
  const allSkills = skillTool(skills, requested);
  const hideSkills = skills.length > 0 && !fits(allSkills);
  const hideTools = !fits(mcp);
  const hidden = [
    ...(hideSkills ? [`${skills.length} skills (instructions the user wrote)`] : []),
    ...(hideTools ? [`${mcp.length} tools from ${serversOf(mcp).join(", ")}`] : []),
  ];
  return [
    ...(skills.length > 0 ? [hideSkills ? skillTool(skills, requested, true) : allSkills] : []),
    ...(hidden.length > 0 ? [findTool(hidden)] : []),
    ...(hideTools ? [useTool] : mcp),
  ];
}

/** What an agent may use beyond the built-in tools. */
export async function catalogTools(
  requestedIn: (skills: Skill[]) => string[],
): Promise<{ definitions: ToolDefinition[]; unavailable: string[] }> {
  const [skills, mcp] = await Promise.all([listSkills(), mcpToolsForAgents()]);
  return {
    definitions: offer(skills, requestedIn(skills), mcp.definitions),
    unavailable: mcp.unavailable,
  };
}

export function describeFound(
  skills: Skill[],
  mcp: ToolDefinition[],
  query: string,
): string {
  const found = rank(
    [
      ...skills.map(({ name, description }) => ({
        name,
        description,
        text: `Skill ${name}: ${description}\nLoad it with ${SKILL_TOOL}.`,
      })),
      ...mcp.map(({ function: tool }) => ({
        name: tool.name.split("__").slice(1).join(" "),
        description: tool.description ?? "",
        text:
          `Tool ${tool.name}: ${tool.description ?? ""}\n` +
          `Parameters: ${JSON.stringify(tool.parameters)}`,
      })),
    ],
    query,
    MAX_FOUND,
  );
  if (found.length === 0) return "Nothing fits. Try other words, or go on without.";
  return found.map((item) => item.text).join("\n\n");
}

export async function findTools(query: string): Promise<string> {
  const [skills, mcp] = await Promise.all([listSkills(), mcpToolsForAgents()]);
  return describeFound(skills, mcp.definitions, query);
}
