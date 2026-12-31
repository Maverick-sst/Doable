import { describe, expect, test } from "bun:test";
import type { ToolDefinition } from "@/src/providers";
import { describeFound, offer } from "@/src/runtime/catalog";
import { rank } from "@/src/runtime/catalog/rank";
import { clearOldAnswers } from "@/src/hcr/context-engine/selection";
import type { ToolHistoryEntry } from "@/src/hcr/context-engine/types";
import type { Skill } from "@/src/runtime/skills";

const tool = (name: string, description: string): ToolDefinition => ({
  type: "function",
  function: { name, description, parameters: { type: "object", properties: {} } },
});
const skill = (name: string, description: string): Skill => ({ name, description, folder: "/x" });
const names = (tools: ToolDefinition[]): string[] => tools.map((item) => item.function.name);

const issues = [
  tool("mcp__github__create_issue", "[github] Open a new issue in a repository"),
  tool("mcp__github__list_pull_requests", "[github] List pull requests"),
  tool("mcp__docs__queryDocs", "[docs] Read the documentation of a library"),
];
const many = Array.from({ length: 80 }, (_, i) =>
  tool(`mcp__big__action_${i}`, `[big] Does the thing with number ${i}. ${"More words. ".repeat(10)}`),
);

describe("ranked search", () => {
  const items = issues.map(({ function: { name, description = "" } }) => ({ name, description }));
  const first = (query: string): string | undefined => rank(items, query, 5)[0]?.name;

  test("finds by meaning-bearing words, plurals and parts of names", () => {
    expect(first("issues")).toBe("mcp__github__create_issue");
    expect(first("library docs")).toBe("mcp__docs__queryDocs");
    expect(first("pull request")).toBe("mcp__github__list_pull_requests");
    expect(first("docum")).toBe("mcp__docs__queryDocs");
  });

  test("finds nothing rather than something unrelated", () => {
    expect(rank(items, "weather", 5)).toEqual([]);
    expect(rank([], "issue", 5)).toEqual([]);
  });
});

describe("what agents are offered", () => {
  test("a few are listed as they are", () => {
    expect(names(offer([skill("calm", "Calm pages")], [], issues))).toEqual([
      "load_skill",
      ...names(issues),
    ]);
    expect(offer([], [], [])).toEqual([]);
  });

  test("many plug-in tools hide behind a search", () => {
    const offered = offer([skill("calm", "Calm pages")], [], [...issues, ...many]);
    expect(names(offered)).toEqual(["load_skill", "find_tools", "use_tool"]);
    expect(JSON.stringify(offered)).toContain("83 tools from big, docs, github");
    expect(JSON.stringify(offered).length).toBeLessThan(3_000);
  });

  test("many skills hide too, but one asked for by name is still named", () => {
    const skills = Array.from({ length: 100 }, (_, i) => skill(`s${i}`, "What it is for ".repeat(9)));
    const offered = offer(skills, ["s7"], []);
    expect(names(offered)).toEqual(["load_skill", "find_tools"]);
    expect(offered[0].function.description).toContain("load them first: s7");
    expect(offered[0].function.description).not.toContain("s8");
  });

  test("a search result has what is needed to use it", () => {
    const text = describeFound([skill("issue-style", "How to write an issue")], issues, "issue");
    expect(text).toContain("Tool mcp__github__create_issue");
    expect(text).toContain("Parameters:");
    expect(text).toContain("Skill issue-style");
    expect(describeFound([], issues, "weather")).toContain("Nothing fits");
  });
});

describe("clearing old answers", () => {
  const LIMIT = 1_000;
  const step = (id: number, name = "read_file"): ToolHistoryEntry[] => [
    { role: "assistant", content: null, tool_calls: [{ id: `c${id}`, function: { name } }] },
    { role: "tool", content: `${id} `.padEnd(400, "x"), tool_call_id: `c${id}` },
  ];
  const cleared = (entries: ToolHistoryEntry[]): number[] =>
    entries.flatMap((entry, i) => (entry.content?.startsWith("(An old answer") ? [i] : []));

  test("leaves a short history alone", () => {
    const history = [...step(1), ...step(2)];
    expect(clearOldAnswers(history, LIMIT)).toBe(history);
  });

  test("keeps the newest and every skill, and moves in steps", () => {
    const history = Array.from({ length: 12 }, (_, i) =>
      step(i, i === 0 ? "load_skill" : "read_file"),
    ).flat();
    const lengths = new Set<number>();
    for (let end = 2; end <= history.length; end += 2) {
      const found = cleared(clearOldAnswers(history.slice(0, end), LIMIT));
      expect(found).not.toContain(1);
      expect(found).not.toContain(end - 1);
      lengths.add(found.length);
    }
    // Twelve calls, but the start of the request changed only a few times.
    expect(lengths.size).toBeGreaterThan(1);
    expect(lengths.size).toBeLessThan(6);
  });
});
