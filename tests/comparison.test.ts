import { expect, test } from "bun:test";
import { busyMs, usageOf } from "@/src/runtime/comparison/build";

const at = (second: number): Date => new Date(second * 1_000);
const span = (from: number, to: number) => ({ from: at(from), to: at(to) });

test("time at work leaves out waiting and counts parallel work once", () => {
  expect(busyMs([])).toBe(0);
  expect(busyMs([span(100, 110), span(0, 10), span(5, 20)])).toBe(30_000);
  expect(busyMs([span(0, 60), span(10, 20)])).toBe(60_000);
});

test("a cost is only given when a price is set", () => {
  const call = { model: "a", promptTokens: 10, completionTokens: 5, estimatedCostUsd: 0 };
  expect(usageOf([call, null, { ...call, model: "b" }])).toEqual({
    models: ["a", "b"],
    tokens: 30,
    costUsd: null,
  });
  expect(
    usageOf([{ ...call, estimatedCostUsd: 0.5, costSource: "configured_flat_rate" }]).costUsd,
  ).toBe(0.5);
});
