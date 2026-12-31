import { describe, expect, test } from "bun:test";
import { nodeAt, phaseAt, runSpan, usageOf } from "@/components/workspace/hood/replay";
import { buildRunGraph, type RunRecords } from "@/src/runtime/run-graph/build";

const at = (second: number): Date => new Date(Date.UTC(2027, 0, 1, 0, 0, second));
const ms = (second: number): number => at(second).getTime();

function agent(
  id: string,
  type: string,
  start: number | null,
  end: number | null,
  more: Partial<RunRecords["nodes"][number]> = {},
): RunRecords["nodes"][number] {
  return {
    id,
    type,
    status: end === null ? (start === null ? "CREATED" : "RUNNING") : "COMPLETED",
    failureReason: null,
    agentConfigVersion: "1",
    createdAt: at(start ?? 0),
    startedAt: start === null ? null : at(start),
    finishedAt: end === null ? null : at(end),
    toolCalls: [],
    artifacts: [],
    events: [],
    ...more,
  };
}

function records(more: Partial<RunRecords> = {}): RunRecords {
  return { active: false, isChange: false, nodes: [], reports: [], deployments: [], ...more };
}

const edges = (graph: ReturnType<typeof buildRunGraph>): string[] =>
  graph.edges.map((edge) => `${edge.from}>${edge.to}`);

describe("run graph", () => {
  test("engineers fork and join, and the check follows both", () => {
    const graph = buildRunGraph(
      records({
        nodes: [
          agent("b", "BACKEND_ENG", 11, 14),
          agent("s", "SCAFFOLD", 1, 10),
          agent("f", "FRONTEND_ENG", 10, 20),
        ],
        reports: [{ id: "c", status: "PASSED", createdAt: at(21), updatedAt: at(25), durationMs: null }],
      }),
    );
    expect(edges(graph)).toEqual(["s>f", "s>b", "f>c", "b>c"]);
    const place = Object.fromEntries(graph.nodes.map((node) => [node.id, node.column]));
    expect(place).toEqual({ s: 0, f: 1, b: 1, c: 0 });
  });

  test("repair rounds are drawn in the order they happened", () => {
    const graph = buildRunGraph(
      records({
        nodes: [agent("s", "SCAFFOLD", 1, 2), agent("r", "REPAIR", 5, 6)],
        reports: [
          { id: "c2", status: "PASSED", createdAt: at(7), updatedAt: at(8), durationMs: null },
          { id: "c1", status: "FAILED", createdAt: at(3), updatedAt: at(6), durationMs: 1000 },
        ],
        deployments: [
          { id: "d", status: "LIVE", failureReason: null, createdAt: at(9), finishedAt: at(10) },
        ],
      }),
    );
    expect(edges(graph)).toEqual(["s>c1", "c1>r", "r>c2", "c2>d"]);
    // Repair touched the first report later; that did not make the check longer.
    expect(graph.nodes.find((node) => node.id === "c1")?.finishedAt).toBe(at(4).toISOString());
  });

  test("a running build shows what is still to come, a finished one does not", () => {
    const nodes = [agent("f", "FRONTEND_ENG", 1, null)];
    const running = buildRunGraph(records({ active: true, nodes }));
    expect(running.nodes.filter((node) => node.agent === "FRONTEND_ENG")).toHaveLength(1);
    // The plan had nothing for a backend engineer, or both would have started.
    expect(running.nodes.some((node) => node.agent === "BACKEND_ENG")).toBe(false);
    const planning = buildRunGraph(
      records({ active: true, nodes: [agent("p", "PLANNER", 1, null)] }),
    );
    expect(planning.nodes.some((node) => node.agent === "BACKEND_ENG")).toBe(true);
    expect(running.nodes.at(-1)?.agent).toBe("CHECK");
    expect(buildRunGraph(records({ nodes })).nodes).toHaveLength(1);
  });

  test("keeps tool results and unknown payload fields out", () => {
    const [node] = buildRunGraph(
      records({
        nodes: [
          agent("f", "FRONTEND_ENG", 1, 9, {
            toolCalls: [
              {
                id: "t",
                tool: "read_file",
                subject: "src/a.ts",
                status: "SUCCEEDED",
                startedAt: at(2),
                finishedAt: at(3),
              },
            ],
            events: [
              {
                type: "model.usage",
                payload: { model: "m", promptTokens: 10, completionTokens: 2, secret: "x" },
                createdAt: at(4),
              },
              { type: "context.assembled", payload: "broken", createdAt: at(1) },
            ],
          }),
        ],
      }),
    ).nodes;
    expect(node.steps[0]).toEqual({
      id: "t",
      label: "Viewed",
      subject: "src/a.ts",
      status: "done",
      at: at(2).toISOString(),
      durationMs: 1000,
    });
    expect(JSON.stringify(node)).not.toContain("secret");
    expect(node.context).toEqual({ usedTokens: 0, limitTokens: 0, sources: [] });
  });
});

describe("replay", () => {
  const usage = (second: number) => ({
    type: "model.usage",
    payload: { model: "m", promptTokens: 100, completionTokens: 10 },
    createdAt: at(second),
  });
  const [node] = buildRunGraph(
    records({
      nodes: [
        agent("f", "FRONTEND_ENG", 10, 20, {
          events: [usage(12), usage(18)],
          artifacts: [{ type: "FRONTEND_CODE", version: 1 }],
        }),
      ],
    }),
  ).nodes;

  test("shows each moment as it was", () => {
    expect([5, 10, 15, 20].map((second) => phaseAt(node, ms(second)))).toEqual([
      "waiting",
      "running",
      "running",
      "done",
    ]);
    expect(usageOf([nodeAt(node, ms(15))]).input).toBe(100);
    expect(nodeAt(node, ms(15)).made).toEqual([]);
    expect(nodeAt(node, ms(20)).made).toHaveLength(1);
  });

  test("a node cut off without an end time does not run forever", () => {
    const cut = { ...node, status: "FAILED", finishedAt: null };
    expect(phaseAt(cut, ms(999))).toBe("failed");
    expect(runSpan([cut], ms(999))).toEqual({ start: ms(10), end: ms(10) + 1 });
  });

  test("the span follows a running node to now", () => {
    const open = { ...node, status: "RUNNING", finishedAt: null };
    expect(runSpan([open], ms(50))).toEqual({ start: ms(10), end: ms(50) });
    expect(runSpan([], ms(50))).toBeNull();
  });
});
