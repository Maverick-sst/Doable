/**
 * Pause and steer drill. Pauses a build while engineers work, replaces the
 * worker, adds an instruction and continues. Expects the engineer to go on from
 * its saved turns and to follow the instruction, and also one that arrives as
 * it is about to finish. Then stops a build and expects its agents to stop.
 *
 * This script starts its own workers; none may be running on the task queue.
 *
 *   MOCK_EXTRA_TURNS=6 MOCK_DELAY_MS=400 bun scripts/mock-provider.ts
 *   bun scripts/verify-steer.ts
 */
import { spawn, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { NodeType, ProjectStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { addSteeringNote } from "@/src/runtime/control";
import { listWorkspaceFiles } from "@/src/runtime/workspace";
import { cancelBuild, continueBuild, pauseBuild, startBuild } from "@/src/temporal/runtime";
import { seedApprovedPlan } from "./fixtures/approved-plan";

/** Must match MOCK_EXTRA_TURNS: one first file, then these, NOTE-ONE included. */
const EXTRA_TURNS = 6;
const QUIET_MS = 1_500;
const PROJECT_NAME = "steer-drill";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function until(read: () => Promise<boolean>, what: string): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (await read()) return;
    await sleep(50);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function startWorker(): ChildProcess {
  return spawn("scripts/worker.sh", [], { stdio: "ignore" });
}

function engineer(executionId: string) {
  return prisma.node.findFirst({
    where: { executionId, type: NodeType.FRONTEND_ENG },
    include: { toolCalls: true, turns: true },
  });
}

async function turns(executionId: string): Promise<number> {
  return (await engineer(executionId))?.turns.length ?? 0;
}

async function modelCalls(executionId: string): Promise<number> {
  return prisma.runtimeEvent.count({ where: { executionId, type: "model.usage" } });
}

async function main(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  await prisma.project.deleteMany({ where: { name: PROJECT_NAME } });
  const projectId = await seedApprovedPlan(user.id, PROJECT_NAME);
  let worker = startWorker();
  try {
    const started = await startBuild({ projectId, userId: user.id, prompt: "Build it" });
    const build = { projectId, workflowId: started.workflowId, executionId: started.executionId };
    await until(async () => (await turns(build.executionId)) >= 3, "three saved turns");

    assert(await pauseBuild(build), "a running build can be paused");
    assert(!(await pauseBuild(build)), "pausing twice changes nothing");
    await until(
      async () =>
        (await prisma.node.count({
          where: { executionId: build.executionId, status: "RUNNING" },
        })) === 0,
      "both engineers to hold",
    );
    const held = await turns(build.executionId);
    const calls = await modelCalls(build.executionId);
    await sleep(QUIET_MS);
    assert((await modelCalls(build.executionId)) === calls, "no model call while paused");

    const exited = once(worker, "exit");
    worker.kill("SIGKILL");
    await exited;
    worker = startWorker();
    await addSteeringNote(projectId, "Please create NOTE-ONE.txt");
    assert(await continueBuild(build), "a paused build can go on");
    assert(!(await continueBuild(build)), "continuing twice changes nothing");

    // Every file is saved; the call that finishes is next.
    await until(
      async () => (await turns(build.executionId)) >= EXTRA_TURNS + 1,
      "the engineer to reach its last call",
    );
    await addSteeringNote(projectId, "Please create NOTE-TWO.txt");
    await until(async () => {
      const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
      assert(project.status !== ProjectStatus.FAILED, `failed: ${project.failureReason}`);
      return project.status === ProjectStatus.IDLE;
    }, "the build to finish");

    const files = await listWorkspaceFiles(projectId);
    assert(files.includes("NOTE-ONE.txt"), "the instruction given while paused was followed");
    assert(files.includes("NOTE-TWO.txt"), "an agent about to finish read the last one first");
    const notes = await prisma.message.findMany({ where: { projectId, steer: true } });
    assert(
      notes.length === 2 && notes.every((note) => note.readBy.includes(NodeType.FRONTEND_ENG)),
      "both notes are marked as read",
    );
    const node = await engineer(build.executionId);
    const paths = node?.toolCalls.filter((call) => call.tool === "create_file") ?? [];
    assert(
      paths.length === EXTRA_TURNS + 2 && paths.every((call) => call.status === "SUCCEEDED"),
      `no file was written twice, got ${paths.length}`,
    );
    const restored = await prisma.runtimeEvent.findFirst({
      where: { nodeId: node?.id, type: "node.turns_restored" },
    });
    const iterations = (restored?.payload as { iterations?: number } | null)?.iterations;
    assert(iterations === held, `went on from turn ${held}, got ${iterations}`);
    await addSteeringNote(projectId, "Too late").then(
      () => assert(false, "a finished build takes no notes"),
      () => undefined,
    );
    console.log(`Pause and steer: PASS (held at turn ${held})`);

    const stoppedId = await seedApprovedPlan(user.id, PROJECT_NAME);
    const second = await startBuild({ projectId: stoppedId, userId: user.id, prompt: "Build it" });
    await until(async () => (await turns(second.executionId)) >= 1, "the second build");
    await cancelBuild({ ...second });
    await sleep(QUIET_MS);
    const after = await modelCalls(second.executionId);
    await sleep(QUIET_MS);
    assert((await modelCalls(second.executionId)) === after, "a stopped build calls no model");
    const stopped = await prisma.project.findUniqueOrThrow({ where: { id: stoppedId } });
    assert(stopped.status === ProjectStatus.IDLE, "a stopped project can be used again");
    console.log("Stop: PASS");
  } catch (error) {
    // Said here, since cleaning up can fail as well.
    console.error("Steer drill: FAIL", error);
    throw error;
  } finally {
    const exited = once(worker, "exit");
    if (worker.kill()) await exited;
    await prisma.project.deleteMany({ where: { name: PROJECT_NAME } });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Steer drill: FAIL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
