import { describe, expect, test } from "bun:test";
import { NodeType } from "@prisma/client";
import { ChangePlanSchema, type ChangePlan } from "@/src/cognition/types/artifact-validators";
import { mergeCriteria } from "@/src/runtime/acceptance";
import { changeSuccessors } from "@/src/runtime/workflows/hcr/change-run";

const task = (id: string, file: string) => ({
  id,
  title: id,
  description: id,
  filesToModify: [file],
});

function plan(input: Record<string, unknown>): ChangePlan {
  return ChangePlanSchema.parse({ summary: "s", ...input });
}

describe("Change graph", () => {
  test("runs only the engineers that have a task", () => {
    const frontend = plan({ frontendTasks: [task("FE", "a.tsx")] });
    expect(changeSuccessors(NodeType.CHANGE_PLANNER, frontend)).toEqual(["FRONTEND_ENG"]);
    expect(changeSuccessors(NodeType.FRONTEND_ENG, frontend)).toEqual([]);

    const all = plan({
      sharedTasks: [task("SH", "package.json")],
      frontendTasks: [task("FE", "a.tsx")],
      backendTasks: [task("BE", "b.ts")],
    });
    expect(changeSuccessors(NodeType.CHANGE_PLANNER, all)).toEqual(["SCAFFOLD"]);
    expect(changeSuccessors(NodeType.SCAFFOLD, all)).toEqual(["FRONTEND_ENG", "BACKEND_ENG"]);

    const config = plan({ sharedTasks: [task("SH", "package.json")] });
    expect(changeSuccessors(NodeType.SCAFFOLD, config)).toEqual([]);
  });

  test("rejects empty plans and files with two owners", () => {
    const valid = (input: Record<string, unknown>) =>
      ChangePlanSchema.safeParse({ summary: "s", ...input }).success;
    expect(valid({})).toBe(false);
    expect(valid({ frontendTasks: [task("FE", "package.json")] })).toBe(false);
    expect(
      valid({
        frontendTasks: [task("FE", "a.ts")],
        backendTasks: [{ ...task("BE", "b.ts"), filesToDelete: ["a.ts"] }],
      }),
    ).toBe(false);
  });
});

describe("Criteria after changes", () => {
  const source = (criterion: string) => [
    { feature: "F", acceptanceCriteria: [criterion], priority: "must-have" },
  ];

  test("applies changes in order and ignores case and spacing", () => {
    const merged = mergeCriteria(source("Title is A"), [
      { add: source("Title is B"), remove: ["title  is a"] },
      { add: source("Title is C"), remove: ["Title is B"] },
    ]);
    expect(merged.map((item) => item.criterion)).toEqual(["Title is C"]);
  });
});
