import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Browser, BrowserContext } from "playwright-core";

export interface BrowserEvidence {
  available: boolean;
  reason?: string;
  /** Chrome is installed but the check itself broke; says nothing about the app. */
  probeError?: string;
  url?: string;
  title?: string;
  httpStatus?: number;
  screenshotPath?: string;
  screenshotUrl?: string;
  consoleErrors: string[];
  pageErrors: string[];
  failedRequests: Array<{ url: string; error: string }>;
  blockedRequests: string[];
  httpErrors: Array<{ url: string; status: number; resourceType?: string }>;
  /** False when the rendered page shows no text, media or controls. */
  hasContent?: boolean;
  /** The page did not load although the browser itself works. */
  navigationError?: string;
  domSnapshot?: string;
  durationMs: number;
}

const PRIVATE_HOST_PATTERNS = [
  /^localhost$/i,
  /^127\./,
  /^10\./,
  /^192\.168\./,
  /^169\.254\./,
  /^172\.(1[6-9]|2\d|3[01])\./,
  /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./,
  /^\[?::1\]?$/,
  /\.local$/i,
  /\.internal$/i,
  /^metadata\.google\.internal$/i,
];

export function isPrivateOrLocalHost(hostname: string): boolean {
  return PRIVATE_HOST_PATTERNS.some((pattern) => pattern.test(hostname));
}

export function getEvidenceRoot(): string {
  const configured = process.env.DOABLE_HOME;
  const root = configured
    ? path.resolve(configured)
    : path.join(process.cwd(), ".doable");
  return path.join(root, "evidence");
}

export function getEvidenceDir(projectId: string, runId: string): string {
  return path.join(getEvidenceRoot(), projectId, runId);
}

export async function saveEvidenceScreenshot(
  projectId: string,
  runId: string,
  buffer: Buffer,
  fileName = "screenshot.png",
): Promise<{ absolutePath: string; relativePath: string; url: string }> {
  const directory = getEvidenceDir(projectId, runId);
  await mkdir(directory, { recursive: true });
  const absolutePath = path.join(directory, fileName);
  await writeFile(absolutePath, buffer);
  return {
    absolutePath,
    relativePath: fileName,
    url: `/api/projects/${projectId}/evidence/${runId}/${fileName}`,
  };
}

export async function findBrowser(): Promise<string | null> {
  const candidates = [
    process.env.DOABLE_BROWSER_PATH,
    "/usr/bin/google-chrome",
    "/usr/bin/google-chrome-stable",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/opt/google/chrome/chrome",
  ].filter((value): value is string => Boolean(value));

  for (const candidate of candidates) {
    try {
      await access(candidate);
      return candidate;
    } catch {
      // Try the next candidate.
    }
  }
  return null;
}

function blockedRequestReason(rawUrl: string, previewOrigin: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return "invalid_url";
  }
  if (parsed.protocol === "data:" || parsed.protocol === "blob:") return null;
  if (parsed.origin === previewOrigin) return null;
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return "unsupported_protocol";
  }
  if (isPrivateOrLocalHost(parsed.hostname)) return "private_network";
  return null;
}

function bounded(value: string, max = 2_000): string {
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

const ASSET_TYPES = new Set(["script", "stylesheet", "document"]);

function isSameOrigin(url: string, previewUrl: string | undefined): boolean {
  try {
    return previewUrl !== undefined && new URL(url).origin === new URL(previewUrl).origin;
  } catch {
    return false;
  }
}

/**
 * What a user opening the app would call broken. Console errors and third
 * party requests are evidence only: they are too often noise to fail on.
 */
export function browserProblems(evidence: BrowserEvidence): string[] {
  if (!evidence.available) return [];
  if (evidence.navigationError) {
    return [`The page did not load: ${evidence.navigationError}`];
  }
  const problems: string[] = [];
  if ((evidence.httpStatus ?? 0) >= 400) {
    problems.push(`The page returned HTTP ${evidence.httpStatus}`);
  }
  for (const message of evidence.pageErrors) {
    problems.push(`Uncaught error: ${message}`);
  }
  if (evidence.hasContent === false) {
    problems.push("The page is blank: no visible text, media or controls");
  }
  for (const failure of evidence.failedRequests) {
    // Navigations and prefetches cancel requests on purpose.
    if (failure.error.includes("ERR_ABORTED")) continue;
    if (isSameOrigin(failure.url, evidence.url)) {
      problems.push(`Request failed: ${failure.url} (${failure.error})`);
    }
  }
  for (const failure of evidence.httpErrors) {
    if (!isSameOrigin(failure.url, evidence.url)) continue;
    // A signed-out app may answer 401 to a fetch; a missing script is broken.
    if (failure.status >= 500 || ASSET_TYPES.has(failure.resourceType ?? "")) {
      problems.push(`HTTP ${failure.status}: ${failure.url}`);
    }
  }
  return [...new Set(problems)].slice(0, 20);
}

const LAUNCH_TIMEOUT_MS = 60_000;
const NO_CHROME_SANDBOX = /no usable sandbox|running as root without --no-sandbox/i;

export interface PreviewBrowser {
  context: BrowserContext;
  close(): Promise<void>;
}

/**
 * Host Chrome with a guard that keeps the untrusted page away from private
 * networks. `stayOnPreview` also stops it from navigating to another site.
 */
export async function openPreviewBrowser(
  previewUrl: string,
  options: { stayOnPreview?: boolean } = {},
): Promise<PreviewBrowser> {
  const executablePath = await findBrowser();
  if (!executablePath) throw new Error("No system Chrome/Chromium found");
  const { chromium } = await import("playwright-core");
  const args = ["--disable-dev-shm-usage"];
  let browser: Browser;
  try {
    browser = await chromium.launch({
      headless: true,
      executablePath,
      args,
      timeout: LAUNCH_TIMEOUT_MS,
    });
  } catch (error) {
    // Only where Chrome's sandbox cannot work at all. A slow start must not
    // open an untrusted page unprotected.
    if (!NO_CHROME_SANDBOX.test(error instanceof Error ? error.message : "")) {
      throw error;
    }
    browser = await chromium.launch({
      headless: true,
      executablePath,
      args: ["--no-sandbox", ...args],
    });
  }
  const close = async (): Promise<void> => {
    await browser.close().catch(() => undefined);
  };

  try {
    const previewOrigin = new URL(previewUrl).origin;
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      ignoreHTTPSErrors: true,
    });
    await context.route("**/*", async (route) => {
      const request = route.request();
      const reason = blockedRequestReason(request.url(), previewOrigin);
      if (reason) {
        await route.abort(
          reason === "private_network" ? "addressunreachable" : "blockedbyclient",
        );
        return;
      }
      if (
        options.stayOnPreview &&
        request.isNavigationRequest() &&
        new URL(request.url()).origin !== previewOrigin
      ) {
        await route.abort("blockedbyclient");
        return;
      }
      await route.continue();
    });
    return { context, close };
  } catch (error) {
    await close();
    throw error;
  }
}

/**
 * Browser probe for the live preview. The browser runs on the host because
 * the sandbox has no Chromium; requests to private networks (other than the
 * loopback preview itself) are blocked by an explicit route guard.
 */
export async function captureBrowserEvidence(
  input: BrowserProbeInput,
): Promise<BrowserEvidence> {
  const first = await probeWithin(PROBE_TIMEOUT_MS, input);
  return first.probeError ? probeWithin(PROBE_TIMEOUT_MS, input) : first;
}

const SCREENSHOT_TIMEOUT_MS = 10_000;
/** Above every timeout inside one probe, so it only catches a hung browser. */
const PROBE_TIMEOUT_MS = 90_000;

function emptyEvidence(): BrowserEvidence {
  return {
    available: false,
    consoleErrors: [],
    pageErrors: [],
    failedRequests: [],
    blockedRequests: [],
    httpErrors: [],
    durationMs: 0,
  };
}

async function probeWithin(
  limitMs: number,
  input: BrowserProbeInput,
): Promise<BrowserEvidence> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<BrowserEvidence>((resolve) => {
    timer = setTimeout(
      () =>
        resolve({
          ...emptyEvidence(),
          probeError: "The browser stopped responding",
          durationMs: limitMs,
        }),
      limitMs,
    );
  });
  try {
    return await Promise.race([probeOnce(input), expired]);
  } finally {
    clearTimeout(timer);
  }
}

interface BrowserProbeInput {
  projectId: string;
  runId: string;
  previewUrl: string;
  timeoutMs?: number;
}

async function probeOnce(input: BrowserProbeInput): Promise<BrowserEvidence> {
  const started = Date.now();
  const empty = emptyEvidence();

  if (!(await findBrowser())) {
    return {
      ...empty,
      reason: "No system Chrome/Chromium found for the visual probe",
      durationMs: Date.now() - started,
    };
  }

  let browser: PreviewBrowser | null = null;

  try {
    browser = await openPreviewBrowser(input.previewUrl);
    const { context } = browser;

    const page = await context.newPage();
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedRequests: Array<{ url: string; error: string }> = [];
    const blockedRequests: string[] = [];
    const httpErrors: BrowserEvidence["httpErrors"] = [];

    page.on("console", (message) => {
      if (message.type() === "error") {
        consoleErrors.push(bounded(message.text()));
      }
    });
    page.on("pageerror", (error) => {
      pageErrors.push(bounded(error.message));
    });
    page.on("requestfailed", (request) => {
      const error = request.failure()?.errorText ?? "failed";
      if (error.includes("blockedbyclient") || error.includes("addressunreachable")) {
        blockedRequests.push(bounded(request.url(), 500));
      } else {
        failedRequests.push({ url: bounded(request.url(), 500), error: bounded(error) });
      }
    });
    page.on("response", (response) => {
      if (response.status() >= 400) {
        httpErrors.push({
          url: bounded(response.url(), 500),
          status: response.status(),
          resourceType: response.request().resourceType(),
        });
      }
    });

    let response: Awaited<ReturnType<typeof page.goto>>;
    try {
      response = await page.goto(input.previewUrl, {
        waitUntil: "domcontentloaded",
        timeout: input.timeoutMs ?? 30_000,
      });
    } catch (error) {
      return {
        ...empty,
        available: true,
        url: input.previewUrl,
        navigationError: bounded(
          error instanceof Error ? error.message : String(error),
          500,
        ),
        consoleErrors,
        pageErrors,
        durationMs: Date.now() - started,
      };
    }
    await page.waitForTimeout(1_500);
    try {
      await page.waitForLoadState("networkidle", { timeout: 5_000 });
    } catch {
      // Long-polling apps are still inspectable.
    }

    // Evidence for people, not part of the verdict: Chrome can fail to draw
    // one on a busy machine while the page itself is fine.
    let saved: Awaited<ReturnType<typeof saveEvidenceScreenshot>> | null = null;
    try {
      const screenshot = await page.screenshot({
        fullPage: true,
        animations: "disabled",
        timeout: SCREENSHOT_TIMEOUT_MS,
      });
      saved = await saveEvidenceScreenshot(
        input.projectId,
        input.runId,
        Buffer.from(screenshot),
      );
    } catch {
      saved = null;
    }

    const hasContent = await page.evaluate(() => {
      const body = document.body;
      if (!body) return false;
      if (body.innerText.trim().length > 0) return true;
      return (
        body.querySelector("img, svg, canvas, video, input, button, iframe") !== null
      );
    });

    const domSnapshot = bounded(await page.content(), 200_000);

    return {
      available: true,
      url: input.previewUrl,
      title: bounded(await page.title(), 500),
      httpStatus: response?.status(),
      hasContent,
      screenshotPath: saved?.relativePath,
      screenshotUrl: saved?.url,
      consoleErrors: consoleErrors.slice(0, 50),
      pageErrors: pageErrors.slice(0, 50),
      failedRequests: failedRequests.slice(0, 50),
      blockedRequests: blockedRequests.slice(0, 50),
      httpErrors: httpErrors.slice(0, 50),
      domSnapshot,
      durationMs: Date.now() - started,
    };
  } catch (error) {
    return {
      ...empty,
      probeError: bounded(error instanceof Error ? error.message : String(error), 500),
      durationMs: Date.now() - started,
    };
  } finally {
    await browser?.close();
  }
}
