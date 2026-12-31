import { describe, expect, test } from "bun:test";
import { projectNameFrom } from "@/components/workspace/handoff";

describe("project name from a prompt", () => {
  test("keeps the thing and drops the asking", () => {
    expect(projectNameFrom("Build me a habit tracker with streaks")).toBe(
      "Habit tracker with streaks",
    );
    expect(projectNameFrom("please create an expense splitter")).toBe("Expense splitter");
    expect(projectNameFrom("I want to build a recipe box. It has tags.")).toBe("Recipe box");
  });

  test("ignores skills called in front", () => {
    expect(projectNameFrom("/house-style Build me a recipe box")).toBe("Recipe box");
  });

  test("does not end on a cut-off word", () => {
    expect(projectNameFrom("Build me a simple counter with a reset button")).toBe(
      "Simple counter with a reset",
    );
    expect(projectNameFrom("make a notes app for the whole family and friends")).toBe(
      "Notes app for the whole",
    );
    expect(projectNameFrom("make a shared shopping list with a budget")).toBe(
      "Shared shopping list",
    );
  });

  test("always gives a name", () => {
    expect(projectNameFrom("build me a")).not.toBe("");
    expect(projectNameFrom("...")).toBe("New project");
  });
});
