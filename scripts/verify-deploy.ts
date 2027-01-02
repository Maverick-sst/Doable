/**
 * Deploy drill. Deploys an app for real and expects: only the approved bytes
 * ship, a broken version leaves the live one serving, a wrong setting is fixed
 * without touching the source, rollback works, and the app comes back after
 * its services disappear, as they do in a reboot. Deleting a project in the
 * middle of a deployment leaves nothing running.
 *
 *   bun scripts/mock-provider.ts
 *   bun run temporal:worker
 *   DEPLOY_HEALTH_TIMEOUT_MS=15000 bun scripts/verify-deploy.ts
 */
import { existsSync } from "node:fs";
import { DeploymentStatus, VerificationStatus, type Deployment } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import {
  approveDeployment,
  approveRollback,
  DeployNotAllowedError,
  deployOverview,
  deployStages,
  removeDeployments,
  restoreLiveDeployments,
  stopDeployment,
} from "@/src/runtime/deploy";
import type { DeployStage } from "@/src/runtime/deploy/config";
import { stopAll } from "@/src/runtime/deploy/local-target";
import { deleteProject } from "@/src/runtime/deploy/remove";
import { startDeployment } from "@/src/runtime/deploy/start";
import { readProjectFile, updateProjectFile } from "@/src/runtime/files";
import { run } from "@/src/runtime/sandbox/local";
import { getDeploymentRoot } from "@/src/runtime/workspace";
import { getTemporalClient } from "@/src/temporal/client";
import { seedClicker } from "./fixtures/clicker";

const SERVER = "server.mjs";
const PAGE = "public/index.html";
const DELETE_LIMIT_MS = 15_000;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

/** Stands in for a verification run; the QA and sandbox drills cover those. */
async function markVerified(projectId: string): Promise<string> {
  const { candidate } = await deployOverview(projectId);
  await prisma.verificationReport.create({
    data: {
      projectId,
      status: VerificationStatus.PASSED,
      command: "drill",
      snapshotHash: candidate.snapshotHash,
      steps: [],
      evidence: {},
    },
  });
  return candidate.snapshotHash;
}

async function finish(deployment: Deployment): Promise<Deployment> {
  await startDeployment(deployment);
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    const current = await prisma.deployment.findUniqueOrThrow({
      where: { id: deployment.id },
    });
    if (current.status !== DeploymentStatus.RUNNING) return current;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error("Timed out waiting for the deployment");
}

async function refused(action: Promise<unknown>): Promise<boolean> {
  return action.then(
    () => false,
    (error) => error instanceof DeployNotAllowedError,
  );
}

async function heading(url: string): Promise<string> {
  const deadline = Date.now() + 15_000;
  let last = "";
  while (Date.now() < deadline) {
    const response = await fetch(url).catch(() => null);
    last = (await response?.text().catch(() => "")) ?? "";
    if (response?.ok) return /<h1>(.*?)<\/h1>/.exec(last)?.[1] ?? last;
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
  return `unreachable: ${last}`;
}

async function runningUnits(...names: string[]): Promise<string> {
  const args = ["--user", "list-units", "--no-legend", "--plain", ...names];
  return (await run("systemctl", args, { timeoutMs: 10_000 })).output.trim();
}

async function deleteDuring(userId: string, stage: DeployStage): Promise<void> {
  const { projectId } = await seedClicker(userId, `delete-drill-${stage}`, { working: true });
  const deployment = await approveDeployment(projectId, await markVerified(projectId));
  const { id } = deployment;
  await startDeployment(deployment);
  const deadline = Date.now() + 60_000;
  for (;;) {
    const current = await prisma.deployment.findUniqueOrThrow({ where: { id } });
    if (deployStages(current).some((item) => item.name === stage)) break;
    assert(Date.now() < deadline, `the ${stage} stage never started`);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  const started = Date.now();
  assert(await deleteProject(projectId, userId), "the project was deleted");
  const deleteMs = Date.now() - started;
  assert(deleteMs < DELETE_LIMIT_MS, `deleting during ${stage} took ${deleteMs} ms`);
  await getTemporalClient().workflow.getHandle(`deploy-${id}`).result().catch(() => undefined);
  const settledMs = Date.now() - started;

  const units = await runningUnits(`doable-app-${id}.service`, `doable-gateway-${projectId}.service`);
  assert(units === "", `deleting during ${stage} left: ${units.slice(0, 200)}`);
  assert(!existsSync(getDeploymentRoot(projectId)), `deleting during ${stage} left files`);
  console.log(`Deleted during ${stage}: nothing left (${deleteMs} ms, settled ${settledMs} ms)`);
}

async function main(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  const { projectId } = await seedClicker(user.id, "deploy-drill", { working: true });
  const edit = async (path: string, change: (text: string) => string): Promise<void> => {
    const file = await readProjectFile({ projectId, path });
    await updateProjectFile({ projectId, path, content: change(file.content) });
  };
  const describe = (item: Deployment): string =>
    `${item.status} ${item.failureReason}\n${JSON.stringify(item.stages, null, 1)}`;

  try {
    const { candidate } = await deployOverview(projectId);
    assert(
      await refused(approveDeployment(projectId, candidate.snapshotHash)),
      "an unverified version cannot be deployed",
    );
    const approved = await markVerified(projectId);
    const first = await finish(await approveDeployment(projectId, approved));
    assert(first.status === "LIVE" && first.url, `first deployment: ${describe(first)}`);
    const url = first.url;
    assert((await heading(url)) === "Clicker", "the address serves the app");
    console.log(`First version live: ${deployStages(first).map((item) => item.name)}`);

    const working = (await readProjectFile({ projectId, path: SERVER })).content;
    await edit(SERVER, (text) => `throw new Error("broken on purpose");\n${text}`);
    assert(
      await refused(approveDeployment(projectId, approved)),
      "approval does not carry over to changed source",
    );
    const broken = await finish(
      await approveDeployment(projectId, await markVerified(projectId)),
    );
    assert(
      broken.status === "FAILED" && broken.faultOwner === "code",
      `a code fault is reported, not patched: ${describe(broken)}`,
    );
    assert((await heading(url)) === "Clicker", "the previous version stayed live");
    console.log("Broken version refused; previous version still live");

    await edit(
      SERVER,
      () => `if (!process.env.APP_MODE) throw new Error("APP_MODE is required");\n${working}`,
    );
    await edit(PAGE, (text) => text.replace("<h1>Clicker</h1>", "<h1>Second</h1>"));
    const second = await finish(
      await approveDeployment(projectId, await markVerified(projectId)),
    );
    assert(second.status === "LIVE", `the missing setting was fixed: ${describe(second)}`);
    assert(second.url === url, "the address did not change");
    assert((await heading(url)) === "Second", "the address serves the new version");
    console.log("Missing setting fixed by the deployer; second version live");

    const restored = await finish(await approveRollback(projectId, first.id));
    assert(restored.status === "LIVE", `rollback: ${describe(restored)}`);
    assert((await heading(url)) === "Clicker", "rollback serves the first version");
    console.log("Rolled back");

    await stopAll(projectId);
    assert((await restoreLiveDeployments()) === 1, "the live app was started again");
    assert((await heading(url)) === "Clicker", "it answers at the same address");

    await stopDeployment(projectId);
    const gone = await fetch(url).then(() => false, () => true);
    assert(gone, "a stopped app no longer answers");
  } finally {
    await removeDeployments(projectId);
    await prisma.project.delete({ where: { id: projectId } });
  }
  for (const stage of ["build", "provision", "deploy", "verify"] as const) {
    await deleteDuring(user.id, stage);
  }
  console.log("Deploy drill: PASS");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Deploy drill: FAIL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
