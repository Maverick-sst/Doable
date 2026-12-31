/**
 * Speed of the production build with an empty and a very large project.
 *
 *   bun run build
 *   NEXT_PUBLIC_APP_URL=http://127.0.0.1:3199 scripts/run-drill.sh bench WITH_APP=1 NO_WORKER=1
 *
 * Needs a disposable, migrated Postgres, like the drills. BENCH_JSON=<file> also writes the
 * numbers. Times in ms. Compare two runs on the same idle machine; one alone says little.
 */
import { writeFile } from "node:fs/promises";
import { chromium, type Browser, type Page } from "playwright-core";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { findBrowser } from "@/src/runtime/verification/evidence";
import { LARGE, seedLargeProject } from "./fixtures/large-project";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://127.0.0.1:3000";
const EMPTY_ID = "bench-empty";
const LARGE_ID = "bench-large";
/** Another project's rows, so that a missing index shows. */
const NOISE = ["bench-noise"];
const PAGE_RUNS = 3;
const API_RUNS = 12;
const KEYS = 20;
const WATCH_MS = 4_000;
/** Long enough for one poll. */
const IDLE_MS = 7_000;
const COMPOSER = "Message the agents";

const results: Record<string, number> = {};

function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))];
}

function show(name: string, values: Record<string, number>): void {
  const cells = Object.entries(values).map(([key, value]) => {
    results[`${name}.${key}`] = Math.round(value * 10) / 10;
    return `${key}=${results[`${name}.${key}`]}`;
  });
  console.log(`${name.padEnd(24)} ${cells.join("  ")}`);
}

async function benchApi(name: string, path: string): Promise<void> {
  const times: number[] = [];
  let bytes = 0;
  // The first answers also pay for loading the route.
  for (let run = -2; run < API_RUNS; run += 1) {
    const started = performance.now();
    const response = await fetch(`${APP_URL}${path}`);
    bytes = (await response.arrayBuffer()).byteLength;
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    if (run >= 0) times.push(performance.now() - started);
  }
  show(`api ${name}`, { p50: quantile(times, 0.5), p95: quantile(times, 0.95), kB: bytes / 1024 });
}

async function openPage(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    const seen = { lcp: 0, blocking: 0 };
    Object.assign(window, { bench: seen });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.lcp = entry.startTime;
    }).observe({ type: "largest-contentful-paint", buffered: true });
    new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) seen.blocking += Math.max(0, entry.duration - 50);
    }).observe({ type: "longtask", buffered: true });
  });
  return context.newPage();
}

/** Milliseconds the page's main thread has worked so far. */
async function mainThread(page: Page): Promise<() => Promise<number>> {
  const session = await page.context().newCDPSession(page);
  await session.send("Performance.enable");
  return async () => {
    const { metrics } = await session.send("Performance.getMetrics");
    return (metrics.find((item) => item.name === "TaskDuration")?.value ?? 0) * 1000;
  };
}

async function benchPage(
  browser: Browser,
  name: string,
  path: string,
  ready: (page: Page) => Promise<unknown>,
): Promise<void> {
  const runs: Record<string, number>[] = [];
  for (let run = 0; run < PAGE_RUNS; run += 1) {
    const page = await openPage(browser);
    const session = await page.context().newCDPSession(page);
    const worked = await mainThread(page);
    const urls = new Map<string, string>();
    const sent = { js: 0, css: 0 };
    await session.send("Network.enable");
    session.on("Network.responseReceived", (event) => {
      urls.set(event.requestId, new URL(event.response.url).pathname);
    });
    session.on("Network.loadingFinished", (event) => {
      const url = urls.get(event.requestId) ?? "";
      if (url.endsWith(".js")) sent.js += event.encodedDataLength / 1024;
      if (url.endsWith(".css")) sent.css += event.encodedDataLength / 1024;
    });
    await page.goto(`${APP_URL}${path}`, { waitUntil: "commit" });
    await ready(page);
    const usable = await page.evaluate(() => performance.now());
    await page.waitForTimeout(300);
    const seen = await page.evaluate(
      () => (window as unknown as { bench: { lcp: number; blocking: number } }).bench,
    );
    runs.push({
      usable,
      work: await worked(),
      lcp: seen.lcp,
      blocking: seen.blocking,
      jsKB: sent.js,
      cssKB: sent.css,
    });
    await page.context().close();
  }
  const median = (key: string): number => quantile(runs.map((item) => item[key]), 0.5);
  const usable = runs.map((item) => item.usable);
  show(`page ${name}`, {
    usable: median("usable"),
    min: Math.min(...usable),
    max: Math.max(...usable),
    work: median("work"),
    lcp: median("lcp"),
    blocking: median("blocking"),
    jsKB: median("jsKB"),
    cssKB: median("cssKB"),
  });
}

const composerReady = (page: Page): Promise<unknown> =>
  page.waitForFunction(
    (label) => document.querySelector(`textarea[aria-label="${label}"]:not(:disabled)`),
    COMPOSER,
  );

/** A long project that is open: typing in it, leaving it alone, watching a build. */
async function benchUse(browser: Browser): Promise<void> {
  const page = await openPage(browser);
  await page.goto(`${APP_URL}/projects/${LARGE_ID}`);
  await composerReady(page);
  await page.waitForTimeout(1_000);
  const worked = await mainThread(page);

  const typed: number[] = [];
  await page.getByLabel(COMPOSER).focus();
  for (let key = 0; key < KEYS; key += 1) {
    typed.push(
      await page.evaluate(async (label) => {
        const field = document.querySelector<HTMLTextAreaElement>(
          `textarea[aria-label="${label}"]`,
        );
        const started = performance.now();
        document.execCommand("insertText", false, "a");
        // Layout is part of what the user waits for.
        field?.getBoundingClientRect();
        return performance.now() - started;
      }, COMPOSER),
    );
  }
  show("type a letter", { p50: quantile(typed, 0.5), p95: quantile(typed, 0.95) });

  let before = await worked();
  await page.waitForTimeout(IDLE_MS);
  show("open and idle", { busyPercent: ((await worked()) - before) / IDLE_MS * 100 });

  for (const [name, label, target] of [
    ["open code", "Code", 'button[title="src/area-1/part-1.tsx"]'],
    ["open under the hood", "Under the hood", ".react-flow__node"],
  ]) {
    const started = performance.now();
    await page.getByLabel(label, { exact: true }).click();
    await page.locator(target).first().waitFor();
    show(name, { ms: performance.now() - started });
  }

  await page.getByLabel("preview", { exact: true }).click();
  await prisma.project.update({ where: { id: LARGE_ID }, data: { status: "IN_PROGRESS" } });
  await page.getByText("Your app is taking shape").waitFor();
  await page.waitForTimeout(1_000);
  const cpu = await browser.newBrowserCDPSession();
  const total = async (): Promise<number> =>
    (await cpu.send("SystemInfo.getProcessInfo")).processInfo.reduce(
      (sum, item) => sum + item.cpuTime * 1000, 0,
    );
  before = await worked();
  const beforeAll = await total();
  await page.waitForTimeout(WATCH_MS);
  show("watching a build", {
    busyPercent: ((await worked()) - before) / WATCH_MS * 100,
    browserCpuPercent: ((await total()) - beforeAll) / WATCH_MS * 100,
  });
  await prisma.project.update({ where: { id: LARGE_ID }, data: { status: "IDLE" } });
  await page.context().close();
}

async function run(): Promise<void> {
  const executablePath = await findBrowser();
  if (!executablePath) throw new Error("No Chromium-family browser found");
  const user = await getCurrentUser();
  if (!user) throw new Error("No local user");
  const none = { messages: 0, nodes: 0, toolCalls: 0, events: 0, files: 0, reports: 0 };
  await seedLargeProject(user.id, EMPTY_ID, none);
  for (const id of [...NOISE, LARGE_ID]) await seedLargeProject(user.id, id, LARGE);
  await prisma.$executeRawUnsafe("ANALYZE");

  const project = `/api/projects/${LARGE_ID}`;
  await benchApi("projects", "/api/projects");
  for (const name of ["status", "timeline", "graph", "verifications", "files"]) {
    await benchApi(name, `${project}/${name}`);
  }
  const browser = await chromium.launch({ executablePath });
  try {
    await benchPage(browser, "/", "/", (page) => page.getByText(LARGE_ID).first().waitFor());
    await benchPage(browser, "/settings", "/settings", (page) =>
      page.getByRole("heading").first().waitFor(),
    );
    await benchPage(browser, "empty project", `/projects/${EMPTY_ID}`, composerReady);
    await benchPage(browser, "large project", `/projects/${LARGE_ID}`, composerReady);
    await benchUse(browser);
  } finally {
    await browser.close();
    await prisma.project.deleteMany({ where: { id: { in: [EMPTY_ID, LARGE_ID, ...NOISE] } } });
  }
  if (process.env.BENCH_JSON) {
    await writeFile(process.env.BENCH_JSON, `${JSON.stringify(results, null, 2)}\n`);
  }
}

run().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error("[bench] FAILED", error);
    process.exit(1);
  },
);
