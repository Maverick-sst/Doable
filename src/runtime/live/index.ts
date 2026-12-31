/**
 * Tells open pages that a project changed, over Redis pub/sub.
 *
 * A message carries nothing: Postgres stays the only record, and the page reads
 * it again. So a lost message costs a short delay and never wrong data, and
 * without REDIS_URL pages simply poll.
 */
import { AsyncLocalStorage } from "node:async_hooks";
import { createClient, type RedisClientType } from "redis";

const PREFIX = "doable:changed:";
/** Many writes close together make one message. */
const SETTLE_MS = 120;
/** Said again, for writes whose transaction took longer to commit. */
const LATE_MS = 1_000;
const CONNECT_MS = 2_000;
const MAX_BACKOFF_MS = 10_000;

const scope = new AsyncLocalStorage<string>();
const settling = new Set<string>();
const late = new Map<string, ReturnType<typeof setTimeout>>();

let publisher: Promise<RedisClientType> | null = null;
let subscriber: Promise<RedisClientType> | null = null;

export function liveUpdatesConfigured(): boolean {
  return Boolean(process.env.REDIS_URL);
}

async function connect(role: string): Promise<RedisClientType> {
  const client: RedisClientType = createClient({
    url: process.env.REDIS_URL,
    // Publishing while Redis is away must fail, not pile up in memory.
    disableOfflineQueue: role === "publisher",
    socket: {
      connectTimeout: CONNECT_MS,
      reconnectStrategy: (retries) => Math.min(250 * 2 ** retries, MAX_BACKOFF_MS),
    },
  });
  let warned = false;
  client.on("error", () => {
    if (!warned) console.warn(`[live] Redis ${role} is unavailable; pages poll meanwhile`);
    warned = true;
  });
  client.on("ready", () => {
    warned = false;
  });
  // Connects in the background and keeps trying, so a late Redis is picked up.
  await Promise.race([
    client.connect().catch(() => undefined),
    new Promise((resolve) => setTimeout(resolve, CONNECT_MS).unref()),
  ]);
  return client;
}

async function publish(projectId: string): Promise<void> {
  publisher ??= connect("publisher");
  const client = await publisher;
  if (client.isReady) await client.publish(PREFIX + projectId, "").catch(() => undefined);
}

/** Writes made while `work` runs are announced for this project. */
export function runInProject<T>(projectId: string, work: () => Promise<T>): Promise<T> {
  return scope.run(projectId, work);
}

/** Called after every database write; does nothing outside `runInProject`. */
export function noteWrite(): void {
  const projectId = scope.getStore();
  if (!projectId || !liveUpdatesConfigured()) return;
  clearTimeout(late.get(projectId));
  late.set(
    projectId,
    setTimeout(() => {
      late.delete(projectId);
      void publish(projectId);
    }, LATE_MS),
  );
  if (settling.has(projectId)) return;
  settling.add(projectId);
  setTimeout(() => {
    settling.delete(projectId);
    void publish(projectId);
  }, SETTLE_MS);
}

/** Null when live updates are off or Redis does not answer. */
export async function subscribeToProject(
  projectId: string,
  onChange: () => void,
): Promise<(() => Promise<void>) | null> {
  if (!liveUpdatesConfigured()) return null;
  subscriber ??= connect("subscriber");
  const client = await subscriber;
  if (!client.isReady) return null;
  const channel = PREFIX + projectId;
  // A new function each time, so one page leaving does not silence another.
  const listener = (): void => onChange();
  await client.subscribe(channel, listener);
  return async () => {
    await client.unsubscribe(channel, listener).catch(() => undefined);
  };
}

export async function liveUpdatesHealth(): Promise<"off" | "ready" | "unavailable"> {
  if (!liveUpdatesConfigured()) return "off";
  subscriber ??= connect("subscriber");
  return (await subscriber).isReady ? "ready" : "unavailable";
}
