/**
 * Deletes a project while the worker is busy with one deploy stage, and prints
 * what is left. Runs on its own: it needs a database and fake systemd commands,
 * which are in place before anything reads the environment.
 *
 *   bun tests/fixtures/delete-while-deploying.ts <stage> [crash]
 */
import { existsSync } from "node:fs";
import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite/vector";
import { createPostgresServer } from "../../cli/postgres.mjs";
import type { DeployStage } from "../../src/runtime/deploy/config";

const stage = process.argv[2] as DeployStage;
const workerCrashes = process.argv[3] === "crash";

const home = await mkdtemp(path.join(tmpdir(), "doable-delete-"));
const units = path.join(home, "units");
const bin = path.join(home, "bin");
await Promise.all([mkdir(units), mkdir(bin)]);

/** A unit runs while its file exists. Starting one waits until it may go on. */
const COMMANDS = {
  systemctl: `
shift; verb=$1; shift
for unit in "$@"; do
  case $verb in
    stop) rm -f "${units}/$unit" ;;
    is-active) [ -e "${units}/$unit" ] || exit 3 ;;
  esac
done`,
  "systemd-run": `
for arg in "$@"; do case $arg in --unit=*) unit=\${arg#--unit=} ;; esac; done
touch "${home}/starting"
while [ ! -e "${home}/go" ]; do sleep 0.02; done
touch "${units}/$unit"`,
};
for (const [name, script] of Object.entries(COMMANDS)) {
  await writeFile(path.join(bin, name), `#!/bin/sh${script}\n`);
  await chmod(path.join(bin, name), 0o755);
}

const db = await PGlite.create({ extensions: { vector } });
for (const entry of (await readdir("prisma/migrations", { withFileTypes: true }))
  .filter((item) => item.isDirectory())
  .map((item) => item.name)
  .sort()) {
  await db.exec(await readFile(`prisma/migrations/${entry}/migration.sql`, "utf8"));
}
const server = createPostgresServer(db);
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

process.env.PATH = `${bin}:${process.env.PATH}`;
process.env.DOABLE_HOME = home;
process.env.DATABASE_DRIVER = "pg";
process.env.DATABASE_URL =
  `postgresql://postgres@127.0.0.1:${(server.address() as AddressInfo).port}/postgres`;
process.env.REDIS_URL = "";
// Nothing answers here: deleting has to work without Temporal too.
process.env.TEMPORAL_HOST = "127.0.0.1:1";

const { prisma } = await import("@/lib/prisma");
const { runDeployStage } = await import("@/src/runtime/deploy");
const { deleteProject } = await import("@/src/runtime/deploy/remove");
const { getDeploymentRoot, getPortClaimsRoot } = await import("@/src/runtime/workspace");

const user = await prisma.user.create({
  data: { clerkId: "test", email: "test@example.com" },
});
const project = await prisma.project.create({
  data: { name: "test", userId: user.id },
});
const deployment = await prisma.deployment.create({
  data: {
    projectId: project.id,
    releaseId: "release",
    activeKey: project.id,
    target: "local",
    snapshotHash: "0".repeat(64),
    config: { install: "", build: null, start: "node server.mjs", port: 4173, healthPath: "/", env: {} },
    stages: [],
  },
});
const input = { deploymentId: deployment.id, projectId: project.id, releaseId: "release" };

const working = runDeployStage(input, stage).catch(() => ({ ok: false }));
while (!existsSync(path.join(home, "starting"))) await new Promise((done) => setTimeout(done, 10));

const started = Date.now();
if (workerCrashes) {
  // The unit starts, but the worker is gone before it can look again.
  await prisma.project.delete({ where: { id: project.id } });
  await rm(getDeploymentRoot(project.id), { recursive: true, force: true });
} else {
  await deleteProject(project.id, user.id);
}
const deleteMs = Date.now() - started;
await writeFile(path.join(home, "go"), "");
let result = await working;
if (workerCrashes) {
  await writeFile(path.join(units, "doable-app-release.service"), "");
  await writeFile(path.join(units, `doable-gateway-${project.id}.service`), "");
  // Temporal hands the stage to the next worker.
  result = await runDeployStage(input, stage);
}

console.log(
  JSON.stringify({
    ok: result.ok,
    units: await readdir(units),
    folder: existsSync(getDeploymentRoot(project.id)),
    ports: await readdir(getPortClaimsRoot()).catch(() => []),
    deleteMs,
  }),
);
await rm(home, { recursive: true, force: true });
process.exit(0);
