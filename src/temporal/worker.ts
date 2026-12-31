import path from "node:path";
import { NativeConnection, Worker } from "@temporalio/worker";
import { announceChanges } from "./activities/announce";
import * as greetActivities from "./activities/greetActivity";
import * as pilotActivities from "./activities/pilotActivity";
import * as deployActivities from "./activities/deployActivities";
import * as hcrActivities from "./activities/hcrActivities";
import * as memoryActivities from "./activities/memoryActivities";
import * as verificationActivities from "./activities/verificationActivities";
import { restoreLiveDeployments } from "@/src/runtime/deploy";
import {
  getTemporalConnectionOptions,
  getTemporalNamespace,
  getTemporalTaskQueue,
} from "./client";

function assertWorkerEnvironment() {
  const missing: string[] = [];
  if (!process.env.DATABASE_URL) missing.push("DATABASE_URL");
  if (
    !process.env.OLLAMA_BASE_URL &&
    !process.env.OPENROUTER_API_KEY &&
    process.env.MODEL_PROVIDER !== "ollama"
  ) {
    missing.push("OLLAMA_BASE_URL or OPENROUTER_API_KEY");
  }
  if (missing.length > 0) {
    console.warn(
      `[temporal-worker] Missing optional environment: ${missing.join(", ")}. ` +
        "Activities that need them will report a clear error.",
    );
  }
}

async function run() {
  assertWorkerEnvironment();

  // Same address and credentials as the client: a worker on another server
  // would never see the builds the app starts.
  const connectionOptions = getTemporalConnectionOptions();
  const namespace = getTemporalNamespace();
  const taskQueue = getTemporalTaskQueue();
  const connection = await NativeConnection.connect(connectionOptions);

  const worker = await Worker.create({
    connection,
    workflowsPath: path.join(__dirname, "workflows", "index.ts"),
    activities: {
      ...greetActivities,
      ...pilotActivities,
      ...hcrActivities,
      ...memoryActivities,
      ...verificationActivities,
      ...deployActivities,
    },
    interceptors: { activity: [announceChanges] },
    taskQueue,
    namespace,
  });

  const shutdown = async () => {
    await worker.shutdown();
    process.exit(0);
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);

  console.log(
    `[temporal-worker] polling queue=${taskQueue} namespace=${namespace} ` +
      `host=${connectionOptions.address}`,
  );
  void restoreLiveDeployments().then(
    (count) => {
      if (count > 0) console.log(`[temporal-worker] restarted ${count} deployed app(s)`);
    },
    () => console.warn("[temporal-worker] could not restore deployed apps"),
  );
  await worker.run();
}

run().catch((error) => {
  console.error(
    "[temporal-worker] failed to start:",
    error instanceof Error ? error.message : String(error),
  );
  process.exit(1);
});