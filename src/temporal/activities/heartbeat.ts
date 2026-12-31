import { Context } from "@temporalio/activity";
import { HEARTBEAT_INTERVAL_MS } from "@/src/runtime/budgets";

/**
 * Heartbeat lease renewal around a long, non-interruptible operation (LLM
 * waits). The wrapped function runs to completion regardless — heartbeats
 * cannot abort an in-flight provider call — but while they arrive the server
 * treats the activity as alive instead of falsely timing it out, and worker
 * loss becomes detectable at the heartbeat timeout. Attempt forensics that
 * used to depend on lossy history exports now also live in worker logs via
 * the start/finish lines this helper emits.
 */
export async function withHeartbeat<T>(
  label: string,
  fn: () => Promise<T>,
): Promise<T> {
  const attempt = Context.current().info.attempt;
  const startedAt = Date.now();
  console.log(`[activity] start ${label} attempt=${attempt}`);
  const timer = setInterval(() => {
    try {
      Context.current().heartbeat({ label, attempt });
    } catch {
      // Activity context gone (shutdown path); the operation itself still
      // runs to completion and reports normally on settle.
    }
  }, HEARTBEAT_INTERVAL_MS);
  try {
    const result = await fn();
    console.log(
      `[activity] finish ${label} attempt=${attempt} ` +
        `elapsedMs=${Date.now() - startedAt}`,
    );
    return result;
  } catch (error) {
    console.log(
      `[activity] error ${label} attempt=${attempt} ` +
        `elapsedMs=${Date.now() - startedAt} ` +
        `message=${error instanceof Error ? error.message : String(error)}`,
    );
    throw error;
  } finally {
    clearInterval(timer);
  }
}
