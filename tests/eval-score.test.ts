import { describe, expect, test } from "bun:test";
import { scorePhase } from "../scripts/eval/score";

const EVEN = { browser: 0.5, code: 0.5 };
const criterion = (priority: string, status: string, outcome: string | null = null) => ({
  priority,
  status,
  outcome,
});
const steps = (test: string) => [
  { name: "build", status: "passed" },
  { name: "test", status: test },
];

describe("Eval score", () => {
  test("is full only when everything worked the first time", () => {
    const criteria = [criterion("must-have", "PASSING")];
    const clean = { status: "PASSED", steps: steps("passed") };
    expect(scorePhase({ criteria, firstCheck: clean }, EVEN).total).toBe(1);
    // Missing tests and a needed repair each cost a third of the code half.
    const repaired = { status: "FAILED", steps: steps("skipped") };
    const score = scorePhase({ criteria, firstCheck: repaired }, EVEN);
    expect(Math.round(score.total * 100)).toBe(67);
  });

  test("weights by priority and ignores what a browser cannot decide", () => {
    const criteria = [
      criterion("must-have", "PASSING"),
      criterion("nice-to-have", "FAILING", "fail"),
      criterion("must-have", "FAILING", "cannot_check"),
    ];
    expect(scorePhase({ criteria, firstCheck: null }, EVEN).browser).toBe(0.75);
  });

  test("gives nothing for a phase that was never checked", () => {
    expect(scorePhase({ criteria: [], firstCheck: null }, EVEN).total).toBe(0);
  });
});
