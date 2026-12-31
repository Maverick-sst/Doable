/** Scoring for one eval phase. Every input is something that was observed. */

const PRIORITY_WEIGHTS: Record<string, number> = {
  "must-have": 3,
  "should-have": 2,
  "nice-to-have": 1,
};

export interface EvalWeights {
  browser: number;
  code: number;
}

export interface PhaseObservation {
  criteria: { priority: string; status: string; outcome: string | null }[];
  /** Steps of the phase's first verification, before any repair. */
  firstCheck: { status: string; steps: { name: string; status: string }[] } | null;
}

export interface PhaseScore {
  /** Share of acceptance criteria QA saw working, weighted by priority. */
  browser: number;
  /** Share of: builds on the first try, passes its tests, needs no repair. */
  code: number;
  total: number;
}

export function scorePhase(
  observed: PhaseObservation,
  weights: EvalWeights,
): PhaseScore {
  let possible = 0;
  let reached = 0;
  for (const item of observed.criteria) {
    // A browser cannot decide these, so they say nothing either way.
    if (item.outcome === "cannot_check") continue;
    const weight = PRIORITY_WEIGHTS[item.priority] ?? 1;
    possible += weight;
    if (item.status === "PASSING") reached += weight;
  }
  const browser = possible === 0 ? 0 : reached / possible;

  const passed = (name: string): boolean =>
    observed.firstCheck?.steps.find((step) => step.name === name)?.status === "passed";
  const signals = [
    passed("build"),
    passed("test"),
    observed.firstCheck?.status === "PASSED",
  ];
  const code = signals.filter(Boolean).length / signals.length;

  const sum = weights.browser + weights.code;
  return {
    browser,
    code,
    total: (browser * weights.browser + code * weights.code) / sum,
  };
}
