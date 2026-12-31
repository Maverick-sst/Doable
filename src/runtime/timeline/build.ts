/** Pure assembly of the workspace timeline. No database, no clock. */

export interface TimelineStep {
  id: string;
  /** A verb for the user: "Edited", "Ran check". */
  label: string;
  subject: string | null;
  status: "running" | "done" | "failed";
  /** Output of a check. Never file content. */
  detail: string | null;
}

export type TimelineItem = { id: string; at: string } & (
  | {
      kind: "message";
      role: "user" | "assistant";
      text: string;
      /** Agents that read a note sent while they worked; null for the rest. */
      readBy: string[] | null;
    }
  | { kind: "summary"; text: string }
  | { kind: "plan"; summary: string; features: string[]; decided: boolean }
  | {
      kind: "agent";
      agent: string;
      status: string;
      note: string | null;
      failureReason: string | null;
      /** Only the latest while it works. The rest is read when it is opened. */
      steps: TimelineStep[];
      stepCount: number;
    }
  | {
      kind: "check";
      status: string;
      attempt: number;
      steps: { name: string; status: string }[];
      screenshotUrl: string | null;
    }
  | {
      kind: "deploy";
      status: string;
      url: string | null;
      failureReason: string | null;
      isRestore: boolean;
      stages: { name: string; status: string }[];
    }
);

export interface StepRecord {
  id: string;
  tool: string;
  subject: string | null;
  status: string;
  result: string | null;
}

export interface TimelineRecords {
  messages: {
    id: string;
    role: string;
    content: string;
    phase: string;
    steer: boolean;
    readBy: string[];
    summary: boolean;
    createdAt: Date;
  }[];
  plan: { id: string; content: unknown; createdAt: Date } | null;
  nodes: {
    id: string;
    type: string;
    status: string;
    failureReason: string | null;
    createdAt: Date;
    startedAt: Date | null;
    /** The summary it finished with. */
    note: string | null;
    stepCount: number;
    /** Newest last. */
    latestCalls: StepRecord[];
  }[];
  reports: {
    id: string;
    status: string;
    attempt: number;
    steps: unknown;
    screenshotUrl: string | null;
    createdAt: Date;
  }[];
  deployments: {
    id: string;
    status: string;
    url: string | null;
    failureReason: string | null;
    isRestore: boolean;
    stages: { name: string; status: string }[];
    createdAt: Date;
  }[];
}

const LABELS: Record<string, string> = {
  create_file: "Created",
  edit_file: "Edited",
  read_file: "Viewed",
  delete_file: "Deleted",
  search_files: "Searched for",
  run_check: "Ran check",
  browser_open: "Opened",
  browser_act: "Used the app",
  record_result: "Recorded",
  load_skill: "Used skill",
  find_tools: "Looked for a tool:",
};

const STEP_STATUS: Record<string, TimelineStep["status"]> = {
  STARTED: "running",
  SUCCEEDED: "done",
};

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

function text(value: unknown): string | null {
  return typeof value === "string" && value ? value : null;
}

/** The screenshot a check took, from its stored evidence. */
export function evidenceScreenshot(evidence: unknown): string | null {
  return text(record(record(evidence).browser).screenshotUrl);
}

/** A tool call in the user's words. Leaves out what it returned. */
export function describeStep(call: {
  id: string;
  tool: string;
  subject: string | null;
  status: string;
}): Omit<TimelineStep, "detail"> {
  const [, server, tool] = /^mcp__(.+?)__(.+)$/.exec(call.tool) ?? [];
  if (server) {
    return {
      id: call.id,
      label: `Asked ${server}`,
      subject: tool,
      status: STEP_STATUS[call.status] ?? "failed",
    };
  }
  return {
    id: call.id,
    label: LABELS[call.tool] ?? call.tool.replaceAll("_", " "),
    subject: call.subject,
    status: STEP_STATUS[call.status] ?? "failed",
  };
}

/** Only a check shows what it returned; file content stays out. */
export function toSteps(calls: StepRecord[]): TimelineStep[] {
  return calls.map((call) => ({
    ...describeStep(call),
    detail: call.tool === "run_check" ? call.result : null,
  }));
}

function agentItem(node: TimelineRecords["nodes"][number]): TimelineItem {
  return {
    kind: "agent",
    id: node.id,
    at: (node.startedAt ?? node.createdAt).toISOString(),
    agent: node.type,
    status: node.status,
    note: node.note,
    failureReason: node.failureReason,
    steps: node.status === "RUNNING" ? toSteps(node.latestCalls) : [],
    stepCount: node.stepCount,
  };
}

function checkItem(report: TimelineRecords["reports"][number]): TimelineItem {
  const steps = Array.isArray(report.steps) ? report.steps.map(record) : [];
  return {
    kind: "check",
    id: report.id,
    at: report.createdAt.toISOString(),
    status: report.status,
    attempt: report.attempt,
    steps: steps.map((step) => ({
      name: text(step.name) ?? "step",
      status: text(step.status) ?? "unknown",
    })),
    screenshotUrl: report.screenshotUrl,
  };
}

/**
 * Oldest first. A node that has not started has done nothing worth showing,
 * so it is left out until it does.
 */
export function buildTimeline(records: TimelineRecords): TimelineItem[] {
  const items: TimelineItem[] = records.messages
    .filter((message) => message.role === "USER" || message.role === "ASSISTANT")
    .map((message) => {
      const at = message.createdAt.toISOString();
      if (message.summary) {
        return { kind: "summary" as const, id: message.id, at, text: message.content };
      }
      return {
      kind: "message" as const,
      id: message.id,
      at,
      role: message.role === "USER" ? ("user" as const) : ("assistant" as const),
      text: message.content,
      readBy: message.steer ? message.readBy : null,
      };
    });

  if (records.plan) {
    const content = record(records.plan.content);
    items.push({
      kind: "plan",
      id: records.plan.id,
      at: records.plan.createdAt.toISOString(),
      summary: text(record(content.projectIntent).summary) ?? "",
      features: strings(content.coreFeatures),
      decided: records.nodes.length > 0,
    });
  }

  items.push(
    ...records.nodes.filter((node) => node.status !== "CREATED" || node.startedAt).map(agentItem),
    ...records.reports.map(checkItem),
    ...records.deployments.map((item) => ({
      kind: "deploy" as const,
      id: item.id,
      at: item.createdAt.toISOString(),
      status: item.status,
      url: item.url,
      failureReason: item.failureReason,
      isRestore: item.isRestore,
      stages: item.stages,
    })),
  );

  // Ties keep the order above: a message comes before what it caused.
  return items.sort((a, b) => a.at.localeCompare(b.at));
}
