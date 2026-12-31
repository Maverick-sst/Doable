/**
 * App drill. Uses the production build over HTTP only, as the browser does:
 * idea, discovery, build, export; then check, change, deploy and delete a
 * finished app. The other drills call the runtime directly, so only this one
 * notices what compiling the app breaks.
 *
 *   bun run build
 *   scripts/run-drill.sh verify-app WITH_APP=1
 */
import { getCurrentUser } from "@/src/auth";
import { seedClicker } from "./fixtures/clicker";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://127.0.0.1:3000";
const LIMIT_MS = 120_000;

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const response = await fetch(`${APP_URL}/api/projects${path}`, {
    method,
    headers: { "Content-Type": "application/json", Origin: APP_URL },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  assert(response.ok, `${method} ${path}: HTTP ${response.status} ${text.slice(0, 300)}`);
  return (text ? JSON.parse(text) : null) as T;
}

async function until<T>(read: () => Promise<T | null>, what: string): Promise<T> {
  const deadline = Date.now() + LIMIT_MS;
  while (Date.now() < deadline) {
    const value = await read();
    if (value !== null) return value;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`Timed out waiting for ${what}`);
}

async function buildFinishes(id: string): Promise<void> {
  const status = await until(async () => {
    const current = await call<{ status: string }>("GET", `/${id}/status`);
    return current.status === "IN_PROGRESS" ? null : current.status;
  }, "the build");
  assert(status === "IDLE", `the build ended as ${status}`);
}

/** Waits for a check other than `previous`, so an old pass cannot count. */
async function checkPasses(id: string, previous?: string): Promise<string> {
  const report = await until(async () => {
    const { verification } = await call<{
      verification: { id: string; status: string; output: string } | null;
    }>("GET", `/${id}/verifications`);
    const settled = verification && verification.status !== "RUNNING";
    return settled && verification.id !== previous ? verification : null;
  }, "the check");
  assert(report.status === "PASSED", `the check ended as ${report.status}\n${report.output}`);
  return report.id;
}

async function ideaToBuild(): Promise<void> {
  const { project } = await call<{ project: { id: string } }>("POST", "", {
    name: "app-drill",
    domain: "FULL_STACK_APPLICATION",
  });
  try {
    await call("POST", `/${project.id}/discovery`, { prompt: "A page with a counter" });
    await call("POST", `/${project.id}/chat`, { prompt: "Build it" });
    await buildFinishes(project.id);
    const zip = await fetch(`${APP_URL}/api/projects/${project.id}/export`);
    const bytes = new Uint8Array(await zip.arrayBuffer());
    assert(bytes[0] === 0x50 && bytes[1] === 0x4b, "the export is a ZIP file");
    console.log("Idea, discovery, build, export: done");
  } finally {
    await call("DELETE", `/${project.id}`);
  }
}

async function checkChangeDeploy(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  const { projectId: id } = await seedClicker(user.id, "app-drill-counter", { working: true });
  let url: string | null = null;
  try {
    await call("POST", `/${id}/verifications`);
    const first = await checkPasses(id);
    await call("POST", `/${id}/chat`, { prompt: "Rename the heading to Tap Counter" });
    await buildFinishes(id);
    await checkPasses(id, first);
    console.log("Check, change, check: done");

    interface Overview {
      candidate: { snapshotHash: string; blocker: string | null };
      live: { url: string } | null;
      deployments: { status: string; failureReason: string | null }[];
    }
    const { candidate } = await call<Overview>("GET", `/${id}/deployments`);
    assert(candidate.blocker === null, `cannot deploy: ${candidate.blocker}`);
    await call("POST", `/${id}/deployments`, {
      action: "deploy",
      snapshotHash: candidate.snapshotHash,
    });
    const live = await until(async () => {
      const overview = await call<Overview>("GET", `/${id}/deployments`);
      const latest = overview.deployments[0];
      assert(latest?.status !== "FAILED", `deployment failed: ${latest?.failureReason}`);
      return overview.live;
    }, "the deployment");
    url = live.url;
    const page = await (await fetch(url)).text();
    assert(page.includes("<h1>Tap Counter</h1>"), "the live app has the change");
    console.log("Deploy: done");
  } finally {
    await call("DELETE", `/${id}`);
  }
  const gone = await fetch(url).then(() => false, () => true);
  assert(gone, "deleting the project stops its app");
}

async function main(): Promise<void> {
  const foreign = await fetch(`${APP_URL}/api/projects`, {
    method: "POST",
    headers: { Origin: "http://127.0.0.1:4300" },
    body: "{}",
  });
  assert(foreign.status === 403, "another site cannot write");
  await ideaToBuild();
  await checkChangeDeploy();
  console.log("App drill: PASS");
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("App drill: FAIL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
