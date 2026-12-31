/**
 * Worker crash drill. Kills a worker with SIGKILL while an engineer is mid-loop,
 * starts another, and asserts the node continues from its saved turns.
 *
 * With a sandbox available it also kills that worker in the middle of a check,
 * and asserts the check ends as BLOCKED instead of running forever.
 *
 * This script starts its own workers; none may be running on the task queue.
 * It takes about three minutes: Temporal only notices a dead worker when the
 * two-minute heartbeat lease expires.
 *
 *   MOCK_EXTRA_TURNS=8 MOCK_DELAY_MS=400 bun scripts/mock-provider.ts
 *   bun scripts/verify-crash.ts
 */
import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { ArtifactType, NodeType, ProjectStatus, WorkflowType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { createArtifact } from "@/src/runtime/artifacts/create-artifact";
import { startVerification } from "@/src/runtime/verification/start";
import { startBuild } from "@/src/temporal/runtime";
import { seedClicker } from "./fixtures/clicker";

const EXTRA_TURNS = 8;
const HUNG_BUILD_SECONDS = "583.25";
const PROJECT_NAME = "crash-drill";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

function startWorker(): ChildProcess {
  return spawn("bun", ["src/temporal/worker.ts"], { stdio: "ignore" });
}

async function until<T>(
  read: () => Promise<T | null | false | undefined>,
  seconds: number,
  what: string,
): Promise<T> {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    const value = await read();
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function seedProject(userId: string): Promise<string> {
  await prisma.project.deleteMany({ where: { name: PROJECT_NAME } });
  const project = await prisma.project.create({
    data: { name: PROJECT_NAME, userId, status: ProjectStatus.DISCOVERY },
  });
  await prisma.projectMemory.create({
    data: {
      projectId: project.id,
      domain: "FULL_STACK_APPLICATION",
      requirements: {},
      techStack: {},
      summary: "",
    },
  });
  const workflow = await prisma.workflow.create({
    data: { projectId: project.id, type: WorkflowType.DISCOVERY, status: "COMPLETED" },
  });
  const execution = await prisma.execution.create({
    data: { workflowId: workflow.id, status: "COMPLETED" },
  });
  const node = await prisma.node.create({
    data: {
      executionId: execution.id,
      type: NodeType.DISCOVERY,
      status: "COMPLETED",
      order: 1,
    },
  });
  await createArtifact({
    projectId: project.id,
    workflowId: workflow.id,
    executionId: execution.id,
    nodeId: node.id,
    type: ArtifactType.DISCOVERY_REQUIREMENT,
    producedBy: NodeType.DISCOVERY,
    validationStatus: "VALID",
    content: { projectIntent: { summary: "Crash drill" } },
  });
  await prisma.project.update({
    where: { id: project.id },
    data: { status: ProjectStatus.PENDING },
  });
  return project.id;
}

/** A check whose build never ends, so the kill always lands inside it. */
async function startHungCheck(userId: string): Promise<string | null> {
  if (process.env.SANDBOX_ENABLED === "false") return null;
  const { projectId } = await seedClicker(userId, `${PROJECT_NAME}-check`, {
    working: true,
    files: {
      "package.json": JSON.stringify({
        name: "hung",
        scripts: { build: `sleep ${HUNG_BUILD_SECONDS}`, start: "node server.mjs" },
      }),
    },
  });
  await startVerification({ projectId, userId });
  await until(async () => hungBuilds() > 0, 60, "the hung build to start");
  return projectId;
}

function hungBuilds(): number {
  return execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
    .split("\n")
    .filter((line) => line.trim() === `sleep ${HUNG_BUILD_SECONDS}`).length;
}

async function main() {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  const projectId = await seedProject(user.id);

  let worker = startWorker();
  let checkedId: string | null = null;
  try {
    checkedId = await startHungCheck(user.id);
    const run = await startBuild({ projectId, userId: user.id, prompt: "Build it" });
    const engineer = await until(
      async () => {
        const node = await prisma.node.findFirst({
          where: { executionId: run.executionId, type: NodeType.FRONTEND_ENG },
          include: { turns: true },
        });
        return node && node.turns.length >= 3 ? node : null;
      },
      60,
      "the engineer to save three turns",
    );
    const exited = once(worker, "exit");
    worker.kill("SIGKILL");
    await exited;
    const turnsAtCrash = await prisma.nodeTurn.count({
      where: { nodeId: engineer.id },
    });
    console.log(`Killed the worker after ${turnsAtCrash} turns; waiting for the lease.`);

    worker = startWorker();
    await until(
      async () => {
        const project = await prisma.project.findUnique({ where: { id: projectId } });
        assert(project?.status !== ProjectStatus.FAILED, "the build does not fail");
        return project?.status === ProjectStatus.IDLE;
      },
      240,
      "the build to finish",
    );

    const node = await prisma.node.findUnique({
      where: { id: engineer.id },
      include: { toolCalls: true, turns: true },
    });
    assert(node?.attempt === 2, `the node ran twice, got ${node?.attempt}`);
    const restored = await prisma.runtimeEvent.findFirst({
      where: { nodeId: engineer.id, type: "node.turns_restored" },
    });
    const iterations = (restored?.payload as { iterations?: number } | null)?.iterations;
    assert(iterations === turnsAtCrash, `restored ${iterations} of ${turnsAtCrash} turns`);
    // One first file, the extra files, and mark_complete: no call ran twice.
    assert(
      node.toolCalls.length === EXTRA_TURNS + 2 &&
        node.toolCalls.every((call) => call.status === "SUCCEEDED"),
      `each tool call ran once, got ${node.toolCalls.length}`,
    );
    assert(node.turns.length === 0, "saved turns are removed after completion");

    if (checkedId) {
      const projectId = checkedId;
      assert(hungBuilds() === 0, "the sandbox died with its worker");
      await until(
        async () =>
          (await prisma.verificationReport.count({
            where: { projectId, status: "BLOCKED" },
          })) === 1,
        60,
        "the interrupted check to end as BLOCKED",
      );
      console.log("Interrupted check: ended as BLOCKED");
    }

    console.log("Worker crash drill: PASS");
    console.log(JSON.stringify({ turnsAtCrash, restored: iterations,
      toolCalls: node.toolCalls.length, attempts: node.attempt }));
  } finally {
    worker.kill();
    await prisma.project.deleteMany({
      where: { id: { in: [projectId, ...(checkedId ? [checkedId] : [])] } },
    });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error(
      "Worker crash drill: FAIL",
      error instanceof Error ? error.message : error,
    );
    process.exit(1);
  });
