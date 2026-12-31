import { describe, expect, test } from "bun:test";
import { ArtifactType, NodeStatus, NodeType } from "@prisma/client";
import { findPlanIssues, isRootConfigPath } from "@/src/cognition/plan-validation";
import type { PlanStructure } from "@/src/cognition/plan-validation";
import { validateArtifact } from "@/src/cognition/types/artifact-validators";
import { nextTransition } from "@/src/runtime/workflows/hcr/transition-map";
import {
  composeResumePrompt,
  selectResumeNodes,
} from "@/src/runtime/workflows/hcr/resume-hcr-run";

type Task = PlanStructure["sharedTasks"][number];

function task(id: string, overrides: Partial<Task> = {}): Task {
  return {
    id,
    filesToCreate: [],
    filesToModify: [],
    dependencies: [],
    ...overrides,
  };
}

function plan(overrides: Partial<PlanStructure> = {}): PlanStructure {
  return {
    sharedTasks: [task("SH-1", { filesToCreate: ["package.json"] })],
    frontendTasks: [
      task("FE-1", { filesToCreate: ["src/App.tsx"], dependencies: ["SH-1"] }),
    ],
    backendTasks: [
      task("BE-1", { filesToCreate: ["server/index.ts"], dependencies: ["SH-1"] }),
    ],
    executionOrder: [{ taskIds: ["SH-1"] }, { taskIds: ["FE-1", "BE-1"] }],
    ...overrides,
  };
}

function expectIssue(candidate: PlanStructure, fragment: string): void {
  const issues = findPlanIssues(candidate);
  expect(issues.length).toBe(1);
  expect(issues[0]).toContain(fragment);
}

describe("Execution plan structure", () => {
  test("a well-formed plan has no issues", () => {
    expect(findPlanIssues(plan())).toEqual([]);
  });

  test("rejects duplicate task ids", () => {
    expectIssue(
      plan({ backendTasks: [task("FE-1")], executionOrder: [] }),
      "FE-1 is used more than once",
    );
  });

  test("rejects unknown dependencies and unknown ordered tasks", () => {
    expectIssue(
      plan({ frontendTasks: [task("FE-1", { dependencies: ["FE-9"] })] }),
      "unknown task FE-9",
    );
    expectIssue(
      plan({ executionOrder: [{ taskIds: ["BE-9"] }] }),
      "executionOrder names unknown task BE-9",
    );
  });

  test("rejects cycles, including a task that depends on itself", () => {
    expectIssue(
      plan({
        frontendTasks: [
          task("FE-1", { dependencies: ["FE-2"] }),
          task("FE-2", { dependencies: ["FE-1"] }),
        ],
      }),
      "FE-1 -> FE-2 -> FE-1",
    );
    expectIssue(
      plan({ frontendTasks: [task("FE-1", { dependencies: ["FE-1"] })] }),
      "FE-1 -> FE-1",
    );
  });

  test("a diamond is not a cycle", () => {
    const frontendTasks = [
      task("FE-1"),
      task("FE-2", { dependencies: ["FE-1"] }),
      task("FE-3", { dependencies: ["FE-1"] }),
      task("FE-4", { dependencies: ["FE-2", "FE-3"] }),
    ];
    expect(findPlanIssues(plan({ frontendTasks }))).toEqual([]);
  });

  test("rejects a shared task that waits for an engineer", () => {
    expectIssue(
      plan({ sharedTasks: [task("SH-1", { dependencies: ["BE-1"] })],
        backendTasks: [task("BE-1")] }),
      "cannot depend on BE-1",
    );
  });

  test("rejects two creators for one file, however the path is written", () => {
    expectIssue(
      plan({
        frontendTasks: [
          task("FE-1", { filesToCreate: ["src/App.tsx"] }),
          task("FE-2", { filesToCreate: ["./src/App.tsx"] }),
        ],
        executionOrder: [],
      }),
      "created by both FE-1 and FE-2",
    );
  });

  test("rejects a file both parallel engineers would edit", () => {
    expectIssue(
      plan({
        frontendTasks: [task("FE-1", { filesToModify: ["src/types.ts"] })],
        backendTasks: [task("BE-1", { filesToModify: ["src/types.ts"] })],
      }),
      "touched by frontend and backend",
    );
  });

  test("lets one engineer extend a shared file", () => {
    expect(
      findPlanIssues(
        plan({
          sharedTasks: [task("SH-1", { filesToCreate: ["src/index.css"] })],
          frontendTasks: [task("FE-1", { filesToModify: ["src/index.css"] })],
        }),
      ),
    ).toEqual([]);
  });

  test("keeps root configuration out of parallel tasks", () => {
    expectIssue(
      plan({ backendTasks: [task("BE-1", { filesToModify: ["package.json"] })] }),
      "package.json is root configuration",
    );
    for (const path of ["./vite.config.ts", "tsconfig.app.json", "bun.lock"]) {
      expect(isRootConfigPath(path)).toBe(true);
    }
    for (const path of ["server/package.json", "src/config.ts", "index.html"]) {
      expect(isRootConfigPath(path)).toBe(false);
    }
  });
});

describe("Execution plan artifact", () => {
  const details = { title: "t", description: "d", estimatedLines: 1 };
  const artifact = (backendFile: string) => ({
    sharedTasks: [{ id: "SH-1", title: "t", description: "d" }],
    frontendTasks: [
      { ...task("FE-1", { filesToCreate: ["src/App.tsx"] }), ...details,
        acceptanceCriteria: ["Renders"] },
    ],
    backendTasks: [
      { ...task("BE-1", { filesToCreate: [backendFile] }), ...details,
        acceptanceCriteria: ["Starts"] },
    ],
    executionOrder: [{ phase: 1, taskIds: ["SH-1"], canParallelize: false }],
    projectStructure: { rootFiles: ["package.json"], directories: [] },
    dependencyInstallCommands: [],
  });

  test("shared tasks may omit file lists", () => {
    const content = validateArtifact(
      ArtifactType.EXECUTION_PLAN,
      artifact("server/index.ts"),
    ) as { sharedTasks: Task[] };
    expect(content.sharedTasks[0].filesToCreate).toEqual([]);
  });

  test("an unsafe plan is rejected with the reason", () => {
    let message = "";
    try {
      validateArtifact(ArtifactType.EXECUTION_PLAN, artifact("package.json"));
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("package.json is root configuration");
  });
});

describe("Graph position after a node", () => {
  test("a finished scaffold releases both engineers", () => {
    const next = nextTransition({
      type: NodeType.SCAFFOLD,
      status: NodeStatus.COMPLETED,
    });
    expect(next?.nextNodes).toEqual([NodeType.FRONTEND_ENG, NodeType.BACKEND_ENG]);
  });

  test("an unfinished scaffold releases nobody", () => {
    expect(
      nextTransition({ type: NodeType.SCAFFOLD, status: NodeStatus.INCOMPLETE }),
    ).toBe(null);
  });

  test("engineers end the graph", () => {
    expect(
      nextTransition({ type: NodeType.BACKEND_ENG, status: NodeStatus.COMPLETED }),
    ).toBe(null);
  });
});

describe("Resume position", () => {
  test("both engineers resume when both stopped", () => {
    const nodes = selectResumeNodes([
      { type: NodeType.FRONTEND_ENG, order: 6 },
      { type: NodeType.BACKEND_ENG, order: 6 },
    ]);
    expect(nodes.map((node) => node.type)).toEqual([
      NodeType.BACKEND_ENG,
      NodeType.FRONTEND_ENG,
    ]);
  });

  test("only the furthest position resumes, and nothing means nothing", () => {
    expect(
      selectResumeNodes([
        { type: NodeType.SCAFFOLD, order: 5 },
        { type: NodeType.BACKEND_ENG, order: 6 },
      ]),
    ).toEqual([{ type: NodeType.BACKEND_ENG, order: 6 }]);
    expect(selectResumeNodes([])).toEqual([]);
  });

  test("the resume prompt names every resumed node", () => {
    const prompt = composeResumePrompt({
      originalPrompt: "Build it",
      attempt: 2,
      nodeTypes: [NodeType.BACKEND_ENG, NodeType.FRONTEND_ENG],
      existingFiles: [],
    });
    expect(prompt).toContain("BACKEND_ENG and FRONTEND_ENG");
  });
});
