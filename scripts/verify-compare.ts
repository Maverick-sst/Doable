/**
 * Comparison drill. Copies a plan with a second model, builds both at once,
 * compares them, then copies the finished app and changes only the copy.
 *
 *   scripts/run-drill.sh verify-compare
 */
import { ProjectStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { branchProject } from "@/src/runtime/branch";
import { compareBranch } from "@/src/runtime/comparison";
import { startBuild } from "@/src/temporal/runtime";
import { seedApprovedPlan } from "./fixtures/approved-plan";

const PROJECT_NAME = "compare-drill";
const SECOND_MODEL = "ollama:qwen3:8b";
const LIMIT_MS = 90_000;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function finished(projectId: string): Promise<void> {
  const deadline = Date.now() + LIMIT_MS;
  for (;;) {
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    assert(project.status !== ProjectStatus.FAILED, `failed: ${project.failureReason}`);
    if (project.status === ProjectStatus.IDLE) return;
    assert(Date.now() < deadline, "the build finishes in time");
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

const filesOf = (projectId: string) =>
  prisma.file.findMany({
    where: { projectId },
    orderBy: { path: "asc" },
    select: { path: true, content: true },
  });

async function main(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  const clean = () => prisma.project.deleteMany({ where: { name: { startsWith: PROJECT_NAME } } });
  await clean();
  try {
    const original = await seedApprovedPlan(user.id, PROJECT_NAME);
    const second = await branchProject({
      projectId: original,
      userId: user.id,
      model: SECOND_MODEL,
    });
    assert(!second.built, "a copied plan still has to be built");
    const ids = [original, second.projectId];
    for (const projectId of ids) {
      await startBuild({ projectId, userId: user.id, prompt: "Build it" });
    }
    await Promise.all(ids.map(finished));

    const runs = await compareBranch(second.projectId, user.id);
    assert(runs, "the two can be compared");
    assert(runs[1].model === SECOND_MODEL && runs[1].name.endsWith("(qwen3:8b)"), "named by model");
    assert(runs[0].model === "mock", `the original kept its model, not ${runs[0].model}`);
    for (const run of runs) {
      assert(run.tokens > 0 && run.workMs > 0 && run.files > 0, "work was measured");
    }
    assert((await compareBranch(second.projectId, "someone-else")) === null, "only its owner");

    const copy = await branchProject({ projectId: original, userId: user.id, model: null });
    assert(copy.built, "a copied app counts as built");
    const before = await filesOf(original);
    assert(
      JSON.stringify(await filesOf(copy.projectId)) === JSON.stringify(before),
      "every file was copied",
    );
    await startBuild({ projectId: copy.projectId, userId: user.id, prompt: "Add a reset button" });
    await finished(copy.projectId);
    const planners = await prisma.node.count({
      where: {
        type: "CHANGE_PLANNER",
        execution: { workflow: { projectId: copy.projectId } },
      },
    });
    assert(planners === 1, "the copy was changed, not built again");
    assert(
      JSON.stringify(await filesOf(original)) === JSON.stringify(before),
      "the original did not change",
    );
    console.log("Comparison drill: PASS");
  } finally {
    await clean();
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Comparison drill: FAIL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
