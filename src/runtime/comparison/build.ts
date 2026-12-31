/** Pure parts of comparing two projects. No database. */

export interface Interval {
  from: Date;
  to: Date;
}

/** Time something was at work; parallel work counts once. */
export function busyMs(intervals: Interval[]): number {
  const sorted = [...intervals].sort((a, b) => a.from.getTime() - b.from.getTime());
  let total = 0;
  let end = -Infinity;
  for (const { from, to } of sorted) {
    const start = Math.max(from.getTime(), end);
    if (to.getTime() > start) {
      total += to.getTime() - start;
      end = to.getTime();
    }
  }
  return total;
}

export interface Usage {
  models: string[];
  tokens: number;
  /** Null when no price is set, so that unknown is not shown as free. */
  costUsd: number | null;
}

export function usageOf(payloads: unknown[]): Usage {
  const models = new Set<string>();
  let tokens = 0;
  let costUsd: number | null = null;
  for (const payload of payloads) {
    const usage = (payload ?? {}) as Record<string, unknown>;
    const count = (key: string): number =>
      typeof usage[key] === "number" ? (usage[key] as number) : 0;
    if (typeof usage.model === "string") models.add(usage.model);
    tokens += count("promptTokens") + count("completionTokens");
    if (usage.costSource === "configured_flat_rate") {
      costUsd = (costUsd ?? 0) + count("estimatedCostUsd");
    }
  }
  return { models: [...models].sort(), tokens, costUsd };
}
