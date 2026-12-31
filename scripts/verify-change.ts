/**
 * Change drill. Asks a finished app for a text change. Expects a change plan,
 * only the engineer it needs, every unrelated file byte-identical even though
 * the engineer tries to edit one, and QA to check the new text.
 *
 *   bun scripts/mock-provider.ts
 *   SANDBOX_ADAPTER=local bun run temporal:worker
 *   SANDBOX_ADAPTER=local bun scripts/verify-change.ts
 */
import { ProjectStatus, VerificationStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { readWorkspaceSnapshot } from "@/src/runtime/workspace";
import { BuildNotReadyError } from "@/src/runtime/workflows/hcr/start-hcr-workflow";
import { startBuild } from "@/src/temporal/runtime";
import { seedClicker } from "./fixtures/clicker";

const CHANGED_FILE = "public/index.html";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function until<T>(
  read: () => Promise<T | null | false>,
  what: string,
): Promise<T> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function checksums(projectId: string): Promise<Map<string, string>> {
  const files = await readWorkspaceSnapshot(projectId);
  return new Map(files.map((file) => [file.path, file.checksum]));
}

async function main(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  const { projectId } = await seedClicker(user.id, "change-drill", { working: true });
  const change = {
    projectId,
    userId: user.id,
    prompt: "Rename the heading to Tap Counter",
  };
  try {
    const before = await checksums(projectId);
    const run = await startBuild(change);
    await until(async () => {
      const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
      assert(project.status !== ProjectStatus.FAILED, `failed: ${project.failureReason}`);
      return project.status === ProjectStatus.IDLE;
    }, "the change to finish");

    const nodes = await prisma.node.findMany({
      where: { executionId: run.executionId },
      orderBy: { order: "asc" },
      include: { toolCalls: { orderBy: { createdAt: "asc" } } },
    });
    assert(
      nodes.map((node) => node.type).join() === "CHANGE_PLANNER,FRONTEND_ENG",
      `only the needed engineer ran, got ${nodes.map((node) => node.type)}`,
    );
    assert(
      nodes[1].toolCalls[0].result?.includes("not part of this change"),
      "the edit outside the plan was refused",
    );

    const after = await checksums(projectId);
    const touched = [...new Set([...before.keys(), ...after.keys()])].filter(
      (path) => before.get(path) !== after.get(path),
    );
    assert(touched.join() === CHANGED_FILE, `only the planned file changed, got ${touched}`);

    if (process.env.SANDBOX_ENABLED !== "false") {
      await until(
        async () =>
          (await prisma.verificationReport.count({
            where: { projectId, status: VerificationStatus.RUNNING },
          })) > 0,
        "the check to start",
      );
      const refused = await startBuild(change).then(
        () => false,
        (error) => error instanceof BuildNotReadyError,
      );
      assert(refused, "a change cannot start while the app is being checked");

      const report = await until(
        () =>
          prisma.verificationReport.findFirst({
            where: { projectId, status: { not: VerificationStatus.RUNNING } },
          }),
        "the check to finish",
      );
      assert(report.status === "PASSED", `got ${report.status}\n${report.output}`);
      const criteria = await prisma.acceptanceCriterion.findMany({ where: { projectId } });
      const status = (text: string) =>
        criteria.find((item) => item.criterion.includes(text))?.status;
      assert(status("titled Tap Counter") === "PASSING", "QA checked the new text");
      assert(status("titled Clicker") === undefined, "the outdated criterion is gone");
      assert(status("Add raises") === "PASSING", "QA rechecked what already worked");
    }
    console.log("Change drill: PASS");
  } finally {
    await prisma.project.delete({ where: { id: projectId } });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Change drill: FAIL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
