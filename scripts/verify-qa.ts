/**
 * QA drill. The app builds, serves and looks fine, but its button does
 * nothing. Only an agent that uses it can notice. Expects QA to fail it,
 * repair to fix it, and a second QA pass to confirm it.
 *
 *   bun scripts/mock-provider.ts
 *   SANDBOX_ADAPTER=local bun run temporal:worker
 *   SANDBOX_ADAPTER=local bun scripts/verify-qa.ts
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { ProjectStatus } from "@prisma/client";
import { executeTool } from "@/lib/tool-executor";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { getEvidenceDir } from "@/src/runtime/verification";
import { startVerification } from "@/src/runtime/verification/start";
import { seedClicker } from "./fixtures/clicker";

const PROJECT_NAME = "qa-drill";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function main(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  const { projectId, executionId, engineerId } = await seedClicker(
    user.id,
    PROJECT_NAME,
    { working: false },
  );
  try {
    await startVerification({ projectId, userId: user.id, keepPreview: false });
    const deadline = Date.now() + 120_000;
    let reports: Awaited<ReturnType<typeof prisma.verificationReport.findMany>> = [];
    for (;;) {
      reports = await prisma.verificationReport.findMany({
        where: { projectId },
        orderBy: { attempt: "asc" },
      });
      const last = reports.at(-1)?.status;
      if (last === "PASSED" || last === "BLOCKED" || (last === "FAILED" && reports.length > 1)) break;
      assert(Date.now() < deadline, `timed out with ${reports.map((r) => r.status)}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
    const statuses = reports.map((report) => report.status).join();
    assert(statuses === "FAILED,PASSED", `got ${statuses}\n${reports.at(-1)?.output}`);

    const steps = reports[0].steps as { name: string; status: string; output: string }[];
    const failed = steps.filter((step) => step.status === "failed");
    assert(
      failed.length === 1 && failed[0].name === "acceptance",
      "only QA noticed the broken button",
    );
    assert(failed[0].output.includes("Observed:"), "repair is told what QA saw");

    const criteria = await prisma.acceptanceCriterion.findMany({
      where: { projectId },
      orderBy: { position: "asc" },
    });
    assert(
      criteria.map((item) => item.status).join() === "PASSING,PASSING,FAILING",
      "an unverifiable criterion is never marked passing",
    );
    assert(
      criteria.every((item) => item.snapshotHash === reports[1].snapshotHash),
      "results name the snapshot they were seen on",
    );
    assert(
      existsSync(path.join(getEvidenceDir(projectId, reports[1].id), "criterion-2.png")),
      "a screenshot backs the result",
    );

    const denied = await executeTool(
      "record_result",
      { criterion: "C3", outcome: "pass", observed: "I promise that it works" },
      projectId,
      user.id,
      executionId,
      engineerId,
    );
    assert(denied === "Error: only QA can record a result", `engineer denied: ${denied}`);

    const [project, memory] = await Promise.all([
      prisma.project.findUniqueOrThrow({ where: { id: projectId } }),
      prisma.projectMemory.findUniqueOrThrow({ where: { projectId } }),
    ]);
    assert(project.status === ProjectStatus.IDLE, "a failed check is not a failed build");
    assert(memory.summary === "What was built", "QA and repair keep the project summary");
    console.log("QA drill: PASS");
  } finally {
    await prisma.project.delete({ where: { id: projectId } });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("QA drill: FAIL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
