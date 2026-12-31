/** Pure view of a run at one moment. Times are epoch milliseconds. */
import type { GraphNode } from "@/src/runtime/run-graph/build";

export type Phase = "waiting" | "running" | "done" | "failed";

const GOOD = new Set(["COMPLETED", "PASSED", "LIVE", "SUPERSEDED", "STOPPED"]);

const ms = (value: string | null): number | null => (value ? Date.parse(value) : null);

export function phaseAt(node: GraphNode, moment: number): Phase {
  const start = ms(node.startedAt);
  if (start === null || start > moment) return "waiting";
  const end = ms(node.finishedAt);
  // Nodes stopped from outside have no end time; their status says they are over.
  if (end === null ? node.status === "RUNNING" : end > moment) return "running";
  return GOOD.has(node.status) ? "done" : "failed";
}

/** The node as it was: later steps, calls and results are left out. */
export function nodeAt(node: GraphNode, moment: number): GraphNode {
  const phase = phaseAt(node, moment);
  const over = phase === "done" || phase === "failed";
  return {
    ...node,
    calls: node.calls.filter((call) => Date.parse(call.at) <= moment),
    steps: node.steps
      .filter((step) => Date.parse(step.at) <= moment)
      .map((step) =>
        step.durationMs !== null && Date.parse(step.at) + step.durationMs > moment
          ? { ...step, status: "running" as const, durationMs: null }
          : step,
      ),
    context: phase === "waiting" ? null : node.context,
    made: over ? node.made : [],
    failureReason: over ? node.failureReason : null,
  };
}

/** From the first start to the last thing that happened, or to now. */
export function runSpan(nodes: GraphNode[], now: number): { start: number; end: number } | null {
  const starts = nodes.map((node) => ms(node.startedAt)).filter((value) => value !== null);
  if (!starts.length) return null;
  const running = nodes.some((node) => phaseAt(node, now) === "running");
  const ends = nodes.map((node) => ms(node.finishedAt) ?? ms(node.startedAt) ?? 0);
  const start = Math.min(...starts);
  return { start, end: Math.max(start + 1, running ? now : Math.max(...ends)) };
}

export function elapsedAt(node: GraphNode, moment: number): number | null {
  const start = ms(node.startedAt);
  if (start === null || start > moment) return null;
  const end = ms(node.finishedAt);
  if (end !== null) return Math.min(end, moment) - start;
  return phaseAt(node, moment) === "running" ? moment - start : null;
}

export interface Usage {
  input: number;
  output: number;
  cached: number;
}

export function usageOf(nodes: Pick<GraphNode, "calls">[]): Usage {
  const total = { input: 0, output: 0, cached: 0 };
  for (const call of nodes.flatMap((node) => node.calls)) {
    total.input += call.promptTokens;
    total.output += call.completionTokens;
    total.cached += call.cachedTokens;
  }
  return total;
}

export function formatTokens(count: number): string {
  if (count < 1_000) return String(count);
  if (count < 1_000_000) return `${(count / 1_000).toFixed(count < 10_000 ? 1 : 0)}k`;
  return `${(count / 1_000_000).toFixed(1)}M`;
}

export function formatDuration(value: number): string {
  if (value < 10_000) return `${(value / 1_000).toFixed(1)}s`;
  const seconds = Math.round(value / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes}m ${seconds % 60}s` : `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}
