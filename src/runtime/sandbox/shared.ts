import { SandboxError } from "./errors";

export function intFromEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? "", 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/** Environment every sandboxed command receives. Never holds host secrets. */
export const SANDBOX_ENV: Record<string, string> = {
  HOME: "/home/sandbox",
  TMPDIR: "/tmp",
  CI: "1",
  HOST: "0.0.0.0",
  PORT: "4173",
  NEXT_TELEMETRY_DISABLED: "1",
  PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD: "1",
  COREPACK_ENABLE_DOWNLOAD_PROMPT: "0",
  DO_NOT_TRACK: "1",
  npm_config_update_notifier: "false",
};

/** Most apps are up within a second, so it asks often at first. */
const FIRST_PROBE_MS = 50;
const MAX_PROBE_MS = 400;

/** Polls until the preview answers below 500, or the serving process exits. */
export async function waitForHttp(
  url: string,
  timeoutMs: number,
  exited: () => SandboxError | null,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let lastError = "";
  let pause = FIRST_PROBE_MS;
  while (Date.now() < deadline) {
    const exit = exited();
    if (exit) throw exit;
    try {
      const response = await fetch(url, {
        redirect: "manual",
        signal: AbortSignal.timeout(3_000),
      });
      if (response.status < 500) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolve) => setTimeout(resolve, pause));
    pause = Math.min(pause * 1.5, MAX_PROBE_MS);
  }
  throw new SandboxError(
    "preview_unavailable",
    `Preview did not become reachable: ${lastError.slice(0, 300)}`,
  );
}
