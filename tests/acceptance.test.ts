import { describe, expect, test } from "bun:test";
import { AGENT_DEFINITIONS } from "@/src/hcr/agent-config";
import { judgeCriteria } from "@/src/runtime/acceptance";

function criterion(outcome: string | null, priority = "must-have", position = 1) {
  return { position, feature: "Cart", criterion: "Adds items", priority, outcome, observed: null };
}

describe("Acceptance verdict", () => {
  const status = (...items: ReturnType<typeof criterion>[]) => judgeCriteria(items).status;

  test("a failed must-have fails the check, a lesser one does not", () => {
    expect(status(criterion("pass"), criterion("fail"))).toBe("failed");
    expect(status(criterion("pass"), criterion("fail", "nice-to-have"))).toBe("passed");
  });

  test("not knowing is never a pass", () => {
    expect(status(criterion("pass"), criterion(null))).toBe("blocked");
    expect(status(criterion("cannot_check"), criterion("cannot_check"))).toBe("blocked");
    expect(status()).toBe("blocked");
  });

  test("a seen failure outranks an unfinished check", () => {
    expect(status(criterion("fail"), criterion(null))).toBe("failed");
  });

  test("criteria a browser cannot show do not block the rest", () => {
    expect(status(criterion("pass"), criterion("cannot_check"))).toBe("passed");
  });
});

describe("Separation of duties", () => {
  test("only QA can record results, and QA cannot touch files", () => {
    for (const [agentType, config] of Object.entries(AGENT_DEFINITIONS)) {
      const { eligibleTools } = config.toolPolicy;
      expect(eligibleTools.includes("record_result")).toBe(agentType === "QA_ENG");
      if (agentType === "QA_ENG") {
        expect(eligibleTools.some((tool) => /file|check/.test(tool))).toBe(false);
      }
    }
  });
});
