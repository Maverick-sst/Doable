/**
 * Local sandbox drill. First attacks the sandbox from inside, then sends a
 * healthy app, one with a type error and one with a blank page through the
 * real verify -> repair -> verify workflow.
 *
 * Needs bubblewrap, Chrome, a worker, and network access to the npm registry:
 *   bun scripts/mock-provider.ts
 *   SANDBOX_ADAPTER=local bun run temporal:worker
 *   SANDBOX_ADAPTER=local bun scripts/verify-sandbox.ts
 */
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { VerificationStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { releaseCheckSandbox, runProjectCheck } from "@/src/runtime/checks";
import { createProjectFile, updateProjectFile } from "@/src/runtime/files";
import { LocalSandboxAdapter } from "@/src/runtime/sandbox/local";
import { startVerification } from "@/src/runtime/verification/start";

const PROJECT_PREFIX = "sandbox-drill-";
const HEALTHY = 'document.body.innerHTML = "<h1>Hello from the fixture</h1>";\n';
const FIXTURES = {
  healthy: HEALTHY,
  "type-error": `const count: number = "three";\nconsole.log(count);\n${HEALTHY}`,
  blank: 'console.log("nothing is rendered");\n',
};

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

function projectFiles(main: string): Record<string, string> {
  return {
    "package.json": JSON.stringify({
      name: "fixture",
      private: true,
      type: "module",
      scripts: { build: "tsc --noEmit && vite build", preview: "vite preview" },
      devDependencies: { typescript: "^5.9.0", vite: "^7.0.0" },
    }),
    "tsconfig.json": JSON.stringify({
      compilerOptions: {
        strict: true,
        target: "ES2022",
        module: "ESNext",
        moduleResolution: "bundler",
        lib: ["ES2022", "DOM"],
      },
      include: ["src"],
    }),
    "index.html":
      '<!doctype html><html><head><title>Fixture</title></head><body>' +
      '<script type="module" src="/src/main.ts"></script></body></html>',
    "src/main.ts": main,
  };
}

async function verifyIsolation(): Promise<void> {
  const source = await mkdtemp(path.join(os.tmpdir(), "doable-drill-"));
  const secret = path.join(source, "..", `doable-drill-secret-${process.pid}`);
  await writeFile(path.join(source, "note.txt"), "from the project");
  await writeFile(secret, "untouched");
  process.env.DRILL_SECRET = "must-not-leak";
  const hostServer = createServer((socket) => socket.end("host"));
  await new Promise<void>((resolve) => hostServer.listen(0, "127.0.0.1", resolve));
  const address = hostServer.address();
  assert(address && typeof address === "object", "host server is listening");

  const sandbox = await new LocalSandboxAdapter().create({
    runId: "drill",
    sourceDir: source,
  });
  const sh = (command: string, timeoutMs = 20_000) =>
    sandbox.exec(command, { timeoutMs });
  try {
    assert((await sh("cat note.txt")).output === "from the project", "files are copied");
    assert((await sh(`ls ${os.homedir()}`)).exitCode !== 0, "the home folder is hidden");
    assert(!(await sh("env")).output.includes("must-not-leak"), "host env is hidden");
    assert((await sh("touch /usr/x")).exitCode !== 0, "the system is read-only");
    assert(
      (await sh(`node -e "fetch('http://127.0.0.1:${address.port}').then(()=>process.exit(0),()=>process.exit(7))"`))
        .exitCode === 7,
      "host services are unreachable",
    );
    const tunnel = (host: string) =>
      sh(
        `node -e "require('http').request({host:'127.0.0.1',port:3128,method:'CONNECT',path:'${host}'})` +
          `.on('connect',r=>{console.log(r.statusCode);process.exit()}).end()"`,
      );
    assert((await tunnel("example.com:443")).output.trim() === "403", "other hosts are refused");
    assert(
      (await tunnel("registry.npmjs.org:443")).output.trim() === "200",
      "the registry is reachable",
    );

    await sh(`ln -s ${secret} /workspace/evil.txt`);
    await writeFile(path.join(source, "evil.txt"), "overwritten");
    await sandbox.copyIn(source);
    assert((await readFile(secret, "utf8")) === "untouched", "a planted link cannot escape");

    const slow = await sh("sleep 47.25 & sleep 47.25", 1_500);
    assert(slow.timedOut && slow.exitCode === 124, "a hung command times out");
    await new Promise((resolve) => setTimeout(resolve, 500));
    const left = execFileSync("ps", ["-eo", "args"], { encoding: "utf8" })
      .split("\n")
      .filter((line) => line.trim() === "sleep 47.25");
    assert(left.length === 0, "a timeout leaves no process behind");

    if (sandbox.details.limits === "systemd") {
      const hog = await sh('node -e "const a=[];for(;;)a.push(Buffer.alloc(5e7,1))"', 30_000);
      assert(hog.exitCode !== 0 && !hog.timedOut, "memory is capped");
    }
    console.log(`Isolation: PASS (limits: ${sandbox.details.limits})`);
  } finally {
    await sandbox.destroy();
    hostServer.close();
    await rm(source, { recursive: true, force: true });
    await rm(secret, { force: true });
  }
}

async function createFixture(userId: string, name: string, main: string): Promise<string> {
  const project = await prisma.project.create({
    data: { name: `${PROJECT_PREFIX}${name}`, userId, status: "IDLE" },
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
  for (const [file, content] of Object.entries(projectFiles(main))) {
    await createProjectFile({ projectId: project.id, path: file, content });
  }
  return project.id;
}

async function verifyFixture(userId: string, name: string, main: string): Promise<void> {
  const projectId = await createFixture(userId, name, main);
  await startVerification({ projectId, userId, keepPreview: false });
  const deadline = Date.now() + 170_000;
  for (;;) {
    const reports = await prisma.verificationReport.findMany({
      where: { projectId },
      orderBy: { attempt: "asc" },
    });
    const statuses = reports.map((report) => report.status);
    const last = statuses.at(-1);
    if (last === VerificationStatus.PASSED) {
      const expected = name === "healthy" ? "PASSED" : "FAILED,PASSED";
      assert(statuses.join() === expected, `${name}: expected ${expected}, got ${statuses} ${reports.at(-1)?.output}`);
      const evidence = reports.at(-1)?.evidence as { browser?: { available?: boolean } };
      assert(evidence.browser?.available, `${name}: a real browser opened the page`);
      const seconds = reports.map((report) =>
        (report.steps as { name: string; durationMs: number }[])
          .map((step) => `${step.name} ${(step.durationMs / 1000).toFixed(1)}s`)
          .join(", "),
      );
      console.log(`${name}: ${statuses.join(" -> ")} [${seconds.join(" | ")}]`);
      return;
    }
    const settled = last !== undefined && last !== VerificationStatus.RUNNING;
    if (settled && (reports.length === 2 || last === VerificationStatus.BLOCKED)) {
      throw new Error(`${name}: ${statuses}\n${reports.at(-1)?.output}`);
    }
    assert(Date.now() < deadline, `${name}: timed out with ${statuses}`);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

/** The agent tool: one sandbox is reused and sees later edits. */
async function verifyChecks(userId: string): Promise<void> {
  const projectId = await createFixture(userId, "checks", FIXTURES["type-error"]);
  const check = () => runProjectCheck({ projectId, runId: projectId, check: "build" });
  try {
    const failed = await check();
    assert(failed.startsWith("build: FAILED"), `first check fails: ${failed.slice(0, 300)}`);
    assert(failed.includes("src/main.ts"), "the agent sees which file is wrong");
    await updateProjectFile({ projectId, path: "src/main.ts", content: HEALTHY });
    const started = Date.now();
    const passed = await check();
    assert(passed.startsWith("build: PASSED"), `second check passes: ${passed.slice(0, 300)}`);
    console.log(`run_check: PASS (recheck took ${Date.now() - started}ms)`);
  } finally {
    await releaseCheckSandbox(projectId);
  }
}

async function main(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  await prisma.project.deleteMany({ where: { name: { startsWith: PROJECT_PREFIX } } });
  try {
    await Promise.all([
      verifyIsolation(),
      verifyChecks(user.id),
      ...Object.entries(FIXTURES).map(([name, code]) => verifyFixture(user.id, name, code)),
    ]);
    console.log("Sandbox drill: PASS");
  } finally {
    await prisma.project.deleteMany({ where: { name: { startsWith: PROJECT_PREFIX } } });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Sandbox drill: FAIL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
