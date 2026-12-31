/** Pure assembly of one run as a graph. No database, no clock. */
import { describeStep, type TimelineStep } from "@/src/runtime/timeline/build";

export interface ModelCall {
  at: string;
  model: string;
  promptTokens: number;
  completionTokens: number;
  cachedTokens: number;
}

export interface GraphNode {
  id: string;
  kind: "agent" | "check" | "deploy";
  /** An agent type, or the kind again for the other two. */
  agent: string;
  /** CREATED for work that is expected but has not begun. */
  status: string;
  startedAt: string | null;
  finishedAt: string | null;
  failureReason: string | null;
  configVersion: string | null;
  calls: ModelCall[];
  context: {
    usedTokens: number;
    limitTokens: number;
    sources: { kind: string; label: string; included: boolean; reason: string | null }[];
  } | null;
  steps: (Omit<TimelineStep, "detail"> & { at: string; durationMs: number | null })[];
  made: { type: string; version: number }[];
  /** Grid position: parallel work shares a column. */
  column: number;
  row: number;
}

export interface RunGraph {
  nodes: GraphNode[];
  edges: { from: string; to: string }[];
}

export interface RunRecords {
  /** Shows what is still to come; false for a run that is over. */
  active: boolean;
  isChange: boolean;
  nodes: {
    id: string;
    type: string;
    status: string;
    failureReason: string | null;
    agentConfigVersion: string | null;
    createdAt: Date;
    startedAt: Date | null;
    finishedAt: Date | null;
    toolCalls: {
      id: string;
      tool: string;
      subject: string | null;
      status: string;
      startedAt: Date;
      finishedAt: Date | null;
    }[];
    artifacts: { type: string; version: number }[];
    events: { type: string; payload: unknown; createdAt: Date }[];
  }[];
  reports: {
    id: string;
    status: string;
    createdAt: Date;
    updatedAt: Date;
    durationMs: number | null;
  }[];
  deployments: {
    id: string;
    status: string;
    failureReason: string | null;
    createdAt: Date;
    finishedAt: Date | null;
  }[];
}

const BUILD_STAGES = [
  ["ARCHITECT"],
  ["RESEARCH"],
  ["PRD_REVIEWER"],
  ["PLANNER"],
  ["SCAFFOLD"],
  ["FRONTEND_ENG", "BACKEND_ENG"],
];
const ENGINEERS = new Set(["FRONTEND_ENG", "BACKEND_ENG"]);
/** Where the second line, checking and deploying, begins to be drawn. */
const LINE_GAP = 1;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

type Draft = Omit<GraphNode, "column" | "row">;

function blank(id: string, kind: GraphNode["kind"], agent: string): Draft {
  return {
    id,
    kind,
    agent,
    status: "CREATED",
    startedAt: null,
    finishedAt: null,
    failureReason: null,
    configVersion: null,
    calls: [],
    context: null,
    steps: [],
    made: [],
  };
}

function contextOf(events: RunRecords["nodes"][number]["events"]): GraphNode["context"] {
  const event = events.findLast((item) => item.type === "context.assembled");
  if (!event) return null;
  const payload = record(event.payload);
  const budget = record(payload.budget);
  const sources = Array.isArray(payload.sources) ? payload.sources.map(record) : [];
  return {
    usedTokens: count(budget.usedTokens),
    limitTokens: count(budget.limitTokens),
    sources: sources.map((source) => ({
      kind: text(source.kind),
      label: text(source.label),
      included: source.inclusion !== "dropped",
      reason: text(source.reason) || null,
    })),
  };
}

function agentNode(node: RunRecords["nodes"][number]): Draft {
  return {
    ...blank(node.id, "agent", node.type),
    status: node.status,
    startedAt: node.startedAt?.toISOString() ?? null,
    finishedAt: node.finishedAt?.toISOString() ?? null,
    failureReason: node.failureReason,
    configVersion: node.agentConfigVersion,
    calls: node.events
      .filter((event) => event.type === "model.usage")
      .map((event) => {
        const usage = record(event.payload);
        return {
          at: event.createdAt.toISOString(),
          model: text(usage.model),
          promptTokens: count(usage.promptTokens),
          completionTokens: count(usage.completionTokens),
          cachedTokens: count(usage.cachedPromptTokens),
        };
      }),
    context: contextOf(node.events),
    steps: node.toolCalls
      .filter((call) => call.tool !== "mark_complete")
      .map((call) => ({
        ...describeStep(call),
        at: call.startedAt.toISOString(),
        durationMs: call.finishedAt
          ? call.finishedAt.getTime() - call.startedAt.getTime()
          : null,
      })),
    made: node.artifacts,
  };
}

function checkNode(report: RunRecords["reports"][number]): Draft {
  const over = report.status !== "RUNNING";
  // A report is touched again by repair and QA, so its duration comes first.
  const end =
    report.durationMs === null
      ? report.updatedAt
      : new Date(report.createdAt.getTime() + report.durationMs);
  return {
    ...blank(report.id, "check", "CHECK"),
    status: report.status,
    startedAt: report.createdAt.toISOString(),
    finishedAt: over ? end.toISOString() : null,
  };
}

function deployNode(deployment: RunRecords["deployments"][number]): Draft {
  return {
    ...blank(deployment.id, "deploy", "DEPLOY"),
    status: deployment.status,
    startedAt: deployment.createdAt.toISOString(),
    finishedAt: deployment.finishedAt?.toISOString() ?? null,
    failureReason: deployment.failureReason,
  };
}

/** Engineers work side by side, so neighbours of both kinds are one stage. */
function toStages(nodes: Draft[]): Draft[][] {
  const stages: Draft[][] = [];
  for (const node of nodes) {
    const last = stages.at(-1);
    const joins =
      last &&
      ENGINEERS.has(node.agent) &&
      last.every((item) => ENGINEERS.has(item.agent) && item.agent !== node.agent);
    if (joins) last.push(node);
    else stages.push([node]);
  }
  return stages;
}

function expectedStages(records: RunRecords, seen: Set<string>): Draft[][] {
  if (!records.active || records.isChange) return [];
  return BUILD_STAGES.map((stage) =>
    stage.filter((type) => !seen.has(type)).map((type) => blank(type, "agent", type)),
  ).filter((stage) => stage.length > 0);
}

/**
 * Building on the first line, checking and deploying on the second. Repair
 * rounds are drawn one after another, as they happened, and not as a loop.
 */
export function buildRunGraph(records: RunRecords): RunGraph {
  const order = (node: { startedAt: Date | null; createdAt: Date }): number =>
    (node.startedAt ?? node.createdAt).getTime();
  const agents = [...records.nodes].sort((a, b) => order(a) - order(b)).map(agentNode);
  const isBuilding = (node: Draft): boolean =>
    !["QA", "REPAIR", "DEPLOYER"].includes(node.agent);

  const first = toStages(agents.filter(isBuilding));
  const seen = new Set(agents.map((node) => node.agent));
  for (const stage of expectedStages(records, seen)) {
    // A half-started pair of engineers is completed instead of repeated.
    const last = first.at(-1);
    const pairs = last?.every((node) => ENGINEERS.has(node.agent)) && ENGINEERS.has(stage[0].agent);
    if (last && pairs) last.push(...stage);
    else first.push(stage);
  }

  const second = [
    ...agents.filter((node) => !isBuilding(node)),
    ...records.reports.map(checkNode),
    ...records.deployments.map(deployNode),
  ].sort((a, b) => (a.startedAt ?? "9").localeCompare(b.startedAt ?? "9"));
  if (records.active && !records.reports.length) second.push(blank("CHECK", "check", "CHECK"));

  const tallest = Math.max(1, ...first.map((stage) => stage.length));
  const nodes: GraphNode[] = [];
  const edges: RunGraph["edges"] = [];
  let previous: Draft[] = [];
  const place = (stage: Draft[], column: number, top: number): void => {
    stage.forEach((node, index) => {
      nodes.push({ ...node, column, row: top + index });
      edges.push(...previous.map((from) => ({ from: from.id, to: node.id })));
    });
    previous = stage;
  };
  first.forEach((stage, column) => place(stage, column, (tallest - stage.length) / 2));
  second.forEach((node, column) => place([node], column, tallest + (first.length ? LINE_GAP : 0)));
  return { nodes, edges };
}
