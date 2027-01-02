import { describe, expect, test } from "bun:test";
import { toolCallSubject } from "@/lib/tool-executor";
import { buildTimeline, toSteps, type TimelineRecords } from "@/src/runtime/timeline/build";

const at = (second: number): Date => new Date(Date.UTC(2027, 0, 1, 0, 0, second));

function records(overrides: Partial<TimelineRecords> = {}): TimelineRecords {
  return { messages: [], plan: null, nodes: [], reports: [], deployments: [], ...overrides };
}

function node(
  overrides: Partial<TimelineRecords["nodes"][number]> = {},
): TimelineRecords["nodes"][number] {
  return {
    id: "n1",
    type: "FRONTEND_ENG",
    status: "COMPLETED",
    failureReason: null,
    createdAt: at(1),
    startedAt: at(5),
    note: null,
    stepCount: 0,
    latestCalls: [],
    ...overrides,
  };
}

describe("timeline", () => {
  test("merges every source by time, a message before what it caused", () => {
    const items = buildTimeline(
      records({
        messages: [
          { id: "m2", role: "USER", content: "Build it", phase: "BUILD", steer: false, readBy: [], summary: false, createdAt: at(5) },
          { id: "m1", role: "USER", content: "Hi", phase: "DISCOVERY", steer: false, readBy: [], summary: false, createdAt: at(1) },
        ],
        nodes: [node()],
        reports: [
          { id: "r1", status: "PASSED", attempt: 1, steps: null, screenshotUrl: null, createdAt: at(9) },
        ],
      }),
    );
    expect(items.map((item) => item.id)).toEqual(["m1", "m2", "n1", "r1"]);
  });

  const calls = [
    { id: "t1", tool: "edit_file", subject: "src/App.jsx", status: "SUCCEEDED", result: "secret source" },
    { id: "t2", tool: "run_check", subject: "test", status: "FAILED", result: "1 failed" },
  ];
  const steps = [
    { id: "t1", label: "Edited", subject: "src/App.jsx", status: "done" as const, detail: null },
    { id: "t2", label: "Ran check", subject: "test", status: "failed" as const, detail: "1 failed" },
  ];

  test("shows steps with their subject, and output only for a check", () => {
    expect(toSteps(calls)).toEqual(steps);
  });

  test("a working agent shows its latest steps", () => {
    const [item] = buildTimeline(
      records({ nodes: [node({ status: "RUNNING", stepCount: 9, latestCalls: calls })] }),
    );
    if (item.kind !== "agent") throw new Error("expected an agent item");
    expect([item.steps, item.stepCount]).toEqual([steps, 9]);
  });

  test("a finished agent keeps its note and count, and leaves its steps to be asked for", () => {
    const [item] = buildTimeline(
      records({ nodes: [node({ note: "Added search", stepCount: 2, latestCalls: calls })] }),
    );
    if (item.kind !== "agent") throw new Error("expected an agent item");
    expect([item.note, item.steps, item.stepCount]).toEqual(["Added search", [], 2]);
  });

  test("leaves out nodes that have not started, but keeps paused ones", () => {
    expect(buildTimeline(records({ nodes: [node({ status: "CREATED", startedAt: null })] }))).toEqual([]);
    const paused = buildTimeline(records({ nodes: [node({ status: "CREATED" })] }));
    expect(paused.length).toBe(1);
  });

  test("a plan is decided once anything was built", () => {
    const plan = {
      id: "p1",
      content: { projectIntent: { summary: "A counter" }, coreFeatures: ["count", 3] },
      createdAt: at(2),
    };
    const [open] = buildTimeline(records({ plan }));
    if (open.kind !== "plan") throw new Error("expected a plan item");
    expect([open.summary, open.features, open.decided]).toEqual(["A counter", ["count"], false]);
    const [decided] = buildTimeline(records({ plan, nodes: [node({ status: "CREATED" })] }));
    expect(decided.kind === "plan" && decided.decided).toBe(true);
  });
});

describe("tool call subject", () => {
  test("names the target and never the content", () => {
    expect(toolCallSubject("create_file", { path: "a.ts", content: "SECRET" })).toBe("a.ts");
    expect(toolCallSubject("edit_file", { path: "a.ts", old_str: "x", new_str: "y" })).toBe("a.ts");
    expect(toolCallSubject("record_result", { criterion: "C1", outcome: "pass" })).toBe("C1 pass");
    expect(toolCallSubject("unknown", { path: "a.ts" })).toBeNull();
    expect(toolCallSubject("read_file", { path: 4 })).toBeNull();
  });

  test("keeps a summary whole and cuts anything else between words", () => {
    const summary = "Added a counter above the list. ".repeat(40).trim();
    expect(toolCallSubject("mark_complete", { summary })).toBe(summary);

    const criterion = "the note appears first ".repeat(40).trim();
    const subject = toolCallSubject("record_result", { criterion, outcome: "pass" }) ?? "";
    expect(subject.length).toBeLessThan(601);
    expect(subject.endsWith("…")).toBe(true);
    const kept = subject.slice(0, -1);
    expect(criterion.startsWith(kept)).toBe(true);
    expect(criterion[kept.length]).toBe(" ");
  });
});
