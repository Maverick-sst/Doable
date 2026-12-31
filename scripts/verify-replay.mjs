/**
 * Replays recorded workflows against today's workflow code. A build can be
 * paused for weeks, so an update must still be able to continue it. When this
 * fails, guard the change with `patched()` instead of recording again.
 *
 *   node scripts/verify-replay.mjs
 *
 * To add one: temporal workflow show -w <id> --output json > tests/fixtures/histories/<name>.json
 * then replace every "identity": it holds the name of your machine.
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";

Runtime.install({ logger: new DefaultLogger("ERROR") });

const root = path.resolve(import.meta.dirname, "..");
const folder = path.join(root, "tests/fixtures/histories");
const files = (await readdir(folder)).filter((file) => file.endsWith(".json"));
const histories = await Promise.all(
  files.map(async (file) => ({
    workflowId: file,
    history: JSON.parse(await readFile(path.join(folder, file), "utf8")),
  })),
);

let failed = files.length === 0;
const results = Worker.runReplayHistories(
  { workflowsPath: path.join(root, "src/temporal/workflows/index.ts") },
  histories,
);
for await (const { workflowId, error } of results) {
  failed ||= Boolean(error);
  console.log(`${error ? "FAIL" : "ok  "} ${workflowId}${error ? `: ${error.message}` : ""}`);
}
console.log(`Replay: ${failed ? "FAIL" : "PASS"}`);
process.exit(failed ? 1 : 0);
