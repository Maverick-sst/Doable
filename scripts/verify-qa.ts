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
import { ArtifactType, NodeType, ProjectStatus, WorkflowType } from "@prisma/client";
import { executeTool } from "@/lib/tool-executor";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { createArtifact } from "@/src/runtime/artifacts/create-artifact";
import { createProjectFile } from "@/src/runtime/files";
import { getEvidenceDir } from "@/src/runtime/verification";
import { startVerification } from "@/src/runtime/verification/start";

const PROJECT_NAME = "qa-drill";

const FILES = {
  "package.json": JSON.stringify({
    name: "clicker",
    private: true,
    type: "module",
    scripts: { build: "node --check public/app.js", start: "node server.mjs" },
  }),
  "server.mjs": `import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
createServer(async (request, response) => {
  const script = request.url === "/app.js";
  response.setHeader("content-type", script ? "text/javascript" : "text/html");
  response.end(await readFile(script ? "public/app.js" : "public/index.html"));
}).listen(Number(process.env.PORT), process.env.HOST);
`,
  "public/index.html":
    '<!doctype html><title>Clicker</title><h1>Clicker</h1><p id="count">Count: 0</p>' +
    '<button>Add</button><script src="/app.js"></script>',
  "public/app.js": "// The click handler was never written.\n",
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function seed(userId: string) {
  await prisma.project.deleteMany({ where: { name: PROJECT_NAME } });
  const project = await prisma.project.create({
    data: { name: PROJECT_NAME, userId, status: ProjectStatus.IDLE },
  });
  await prisma.projectMemory.create({
    data: {
      projectId: project.id,
      domain: "FULL_STACK_APPLICATION",
      requirements: {},
      techStack: {},
      summary: "What was built",
    },
  });
  const workflow = await prisma.workflow.create({
    data: { projectId: project.id, type: WorkflowType.HCR, status: "COMPLETED" },
  });
  const execution = await prisma.execution.create({
    data: { workflowId: workflow.id, status: "COMPLETED" },
  });
  const nodes = await Promise.all(
    [NodeType.PRD_REVIEWER, NodeType.FRONTEND_ENG].map((type, order) =>
      prisma.node.create({
        data: { executionId: execution.id, type, status: "COMPLETED", order },
      }),
    ),
  );
  await createArtifact({
    projectId: project.id,
    workflowId: workflow.id,
    executionId: execution.id,
    nodeId: nodes[0].id,
    type: ArtifactType.APPROVED_PRD,
    producedBy: NodeType.PRD_REVIEWER,
    validationStatus: "VALID",
    content: {
      validatedRequirements: [
        {
          feature: "Counter",
          acceptanceCriteria: ["The page is titled Clicker", "Add raises the count by one"],
          priority: "must-have",
          complexity: "low",
        },
        {
          feature: "Privacy",
          acceptanceCriteria: ["The server keeps no logs"],
          priority: "nice-to-have",
          complexity: "low",
        },
      ],
      clarifiedScope: { inScope: ["Counter"], outOfScope: [], deferredToLater: [] },
      resolvedAmbiguities: [],
      implementationReadyPlan: [
        { phase: "1", description: "Build", deliverables: ["UI"], blockers: [] },
      ],
      estimatedComplexity: "low",
      approvalNotes: "Drill",
    },
  });
  for (const [file, content] of Object.entries(FILES)) {
    await createProjectFile({ projectId: project.id, path: file, content });
  }
  return { projectId: project.id, executionId: execution.id, engineerId: nodes[1].id };
}

async function main(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  const { projectId, executionId, engineerId } = await seed(user.id);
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
