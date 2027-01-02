import { describe, expect, test } from "bun:test";
import { findMisplacedSharedFiles } from "@/src/cognition/plan-validation";
import { setupScopeIssue } from "@/src/runtime/workflows/hcr/setup-scope";

const files = (...filesToCreate: string[]) => ({
  id: filesToCreate[0] ?? "T",
  filesToCreate,
  filesToModify: [],
  dependencies: [],
});
const lines = (count: number): string => "const x = 1;\n".repeat(count);

describe("what the setup step may write", () => {
  const plan = { sharedTasks: [files("package.json", "./src/shared/api.ts")] };

  test("the project root and shared files, at any length", () => {
    for (const path of ["package.json", "index.html", "vite.config.js", "src/shared/api.ts"]) {
      expect(setupScopeIssue(plan, path, lines(400))).toBeNull();
    }
  });

  test("only a stub of a file that an engineer builds", () => {
    expect(setupScopeIssue(plan, "src/App.jsx", lines(30))).toBeNull();
    expect(setupScopeIssue(plan, "src/App.jsx", lines(31))).toContain("stub");
  });

  test("no tests", () => {
    for (const path of ["src/App.test.jsx", "tests/app.ts", "src/__tests__/a.ts"]) {
      expect(setupScopeIssue(plan, path, lines(1))).toContain("is a test");
    }
    expect(setupScopeIssue(plan, "src/latest/app.ts", lines(1))).toBeNull();
  });
});

describe("shared tasks of a plan", () => {
  const shared = [files("package.json", ".github/ci.yml", "src/storage.js")];

  test("hold only the project root when one engineer works", () => {
    const frontendTasks = [files("src/App.jsx")];
    const issues = findMisplacedSharedFiles({ sharedTasks: shared, frontendTasks, backendTasks: [] });
    expect(issues.length).toBe(1);
    expect(issues[0]).toContain("src/storage.js");
    expect(issues[0]).toContain("move it to a frontend task");
  });

  test("may hold anything both engineers need", () => {
    const both = {
      sharedTasks: shared,
      frontendTasks: [files("src/App.jsx")],
      backendTasks: [files("server/index.ts")],
    };
    expect(findMisplacedSharedFiles(both)).toEqual([]);
  });
});
