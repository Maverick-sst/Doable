import { describe, expect, test } from "bun:test";
import { spawn } from "node:child_process";
import { run } from "@/src/runtime/sandbox/local";

const TEST_TIMEOUT_MS = 60_000;
/** Long enough for one try at Temporal, short enough for someone who waits. */
const DELETE_LIMIT_MS = 6_000;

interface Leftovers {
  ok: boolean;
  units: string[];
  folder: boolean;
  ports: string[];
  deleteMs: number;
}

async function deleteDuring(...args: string[]): Promise<Leftovers> {
  const child = spawn("bun", ["tests/fixtures/delete-while-deploying.ts", ...args], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let output = "";
  let errors = "";
  child.stdout.on("data", (chunk) => (output += chunk));
  child.stderr.on("data", (chunk) => (errors += chunk));
  await new Promise((resolve) => child.on("close", resolve));
  const result = output.trim().split("\n").at(-1);
  if (!result?.startsWith("{")) throw new Error(`No result: ${errors.slice(-1000)}`);
  return JSON.parse(result) as Leftovers;
}

describe("deleting a project while it is being deployed", () => {
  for (const [stage, what] of [["provision", "gateway"], ["deploy", "app"]]) {
    test(`leaves no ${what} that the worker was just starting`, async () => {
      const { deleteMs, ...left } = await deleteDuring(stage);
      expect(left).toEqual({ ok: false, units: [], folder: false, ports: [] });
      expect(deleteMs).toBeLessThan(DELETE_LIMIT_MS);
    }, TEST_TIMEOUT_MS);
  }

  test("is finished by the next worker when this one crashes", async () => {
    const { ok, units, folder, ports } = await deleteDuring("deploy", "crash");
    expect({ ok, units, folder, ports }).toEqual({ ok: false, units: [], folder: false, ports: [] });
  }, TEST_TIMEOUT_MS);

  test("ends a build that would go on in a deleted folder", async () => {
    const deleted = new AbortController();
    setTimeout(() => deleted.abort(), 50);
    const result = await run("sleep", ["20"], { timeoutMs: 20_000, signal: deleted.signal });
    expect(result.code).toBeNull();
    expect(result.durationMs).toBeLessThan(5_000);
  });
});
