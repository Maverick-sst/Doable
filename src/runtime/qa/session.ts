import type { ElementHandle, Page } from "playwright-core";
import { NodeType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  criterionLabel,
  listCriteria,
  recordCriterion,
  type CriterionOutcome,
} from "@/src/runtime/acceptance";
import {
  openPreviewBrowser,
  saveEvidenceScreenshot,
  type PreviewBrowser,
} from "@/src/runtime/verification/evidence";

const ACTION_TIMEOUT_MS = 5_000;
const SETTLE_MS = 400;
const MAX_ELEMENTS = 80;
const MAX_TEXT_CHARS = 4_000;
const CONTROLS =
  "a[href], button, input:not([type=hidden]), select, textarea, summary, " +
  "[role=button], [role=link], [role=checkbox], [role=tab], [role=menuitem], " +
  "[role=switch], [contenteditable=true]";

export type BrowserAction = "click" | "fill" | "select" | "press";

interface QaSession {
  projectId: string;
  reportId: string;
  snapshotHash: string;
  previewUrl: string;
  browser: PreviewBrowser;
  page: Page;
  controls: ElementHandle<Element>[];
  problems: string[];
  /** Page actions so far. A verdict needs at least one. */
  actions: number;
}

/** Live browsers by QA execution. They exist only while QA runs. */
const sessions = new Map<string, QaSession>();

export async function openQaSession(
  executionId: string,
  input: Pick<
    QaSession,
    "projectId" | "reportId" | "snapshotHash" | "previewUrl"
  >,
): Promise<void> {
  const browser = await openPreviewBrowser(input.previewUrl, {
    stayOnPreview: true,
  });
  const page = await browser.context.newPage();
  const session: QaSession = {
    ...input,
    browser,
    page,
    controls: [],
    problems: [],
    actions: 0,
  };
  page.setDefaultTimeout(ACTION_TIMEOUT_MS);
  page.on("pageerror", (error) =>
    session.problems.push(`Uncaught error: ${error.message.slice(0, 300)}`),
  );
  page.on("response", (response) => {
    if (response.status() >= 400) {
      const { pathname } = new URL(response.url());
      session.problems.push(`HTTP ${response.status()} ${pathname}`);
    }
  });
  page.on("dialog", (dialog) => {
    session.problems.push(`Dialog accepted: ${dialog.message().slice(0, 300)}`);
    void dialog.accept().catch(() => undefined);
  });
  sessions.set(executionId, session);
}

export async function closeQaSession(executionId: string): Promise<void> {
  const session = sessions.get(executionId);
  sessions.delete(executionId);
  await session?.browser.close();
}

function requireSession(executionId: string): QaSession {
  const session = sessions.get(executionId);
  if (!session) throw new Error("No browser is open for this run");
  return session;
}

/** What the model sees after every action: controls by number, then text. */
async function describePage(session: QaSession): Promise<string> {
  const { page } = session;
  await page.waitForTimeout(SETTLE_MS);
  await page
    .waitForLoadState("networkidle", { timeout: 3_000 })
    .catch(() => undefined);

  const visible: ElementHandle<Element>[] = [];
  for (const handle of await page.$$(CONTROLS)) {
    if (visible.length >= MAX_ELEMENTS) break;
    if (await handle.isVisible().catch(() => false)) {
      visible.push(handle as ElementHandle<Element>);
    }
  }
  session.controls = visible;

  const labels = await page.evaluate(
    (elements) =>
      elements.map((element) => {
        const input = element as HTMLInputElement;
        const role = element.getAttribute("role") ?? element.tagName.toLowerCase();
        const type = element.getAttribute("type");
        const name =
          element.getAttribute("aria-label") ||
          input.labels?.[0]?.innerText ||
          (element as HTMLElement).innerText ||
          element.getAttribute("placeholder") ||
          element.getAttribute("name") ||
          element.getAttribute("title") ||
          "";
        const isField = ["input", "textarea", "select"].includes(role);
        const checkable = type === "checkbox" || type === "radio";
        const secret = type === "password" && input.value ? "•••" : null;
        const state = checkable
          ? input.checked ? " (checked)" : " (not checked)"
          : isField
            ? ` value="${secret ?? String(input.value).slice(0, 80)}"`
            : "";
        const off = input.disabled ? " (disabled)" : "";
        const label = name.trim().replace(/\s+/g, " ").slice(0, 80);
        return `${role}${type ? `:${type}` : ""} "${label}"${state}${off}`;
      }),
    visible,
  );
  const text = await page.evaluate(() => document.body?.innerText ?? "");
  const problems = session.problems.splice(0);
  const { pathname, search } = new URL(page.url());

  return [
    `Page: ${pathname}${search} — ${await page.title()}`,
    problems.length > 0 ? `Problems:\n${problems.slice(0, 10).join("\n")}` : "",
    `Controls:\n${labels.map((label, i) => `[${i + 1}] ${label}`).join("\n") || "(none)"}`,
    `Visible text:\n${text.trim().slice(0, MAX_TEXT_CHARS) || "(none)"}`,
  ]
    .filter(Boolean)
    .join("\n\n");
}

export async function qaOpen(executionId: string, path: string): Promise<string> {
  const session = requireSession(executionId);
  const target = new URL(path, session.previewUrl);
  if (target.origin !== new URL(session.previewUrl).origin) {
    return "Error: only paths of the app can be opened, for example /settings";
  }
  session.actions += 1;
  try {
    await session.page.goto(target.href, {
      waitUntil: "domcontentloaded",
      timeout: 30_000,
    });
  } catch {
    return `Error: ${target.pathname} did not load`;
  }
  return describePage(session);
}

export async function qaAct(
  executionId: string,
  input: { action: BrowserAction; control: number; value?: string },
): Promise<string> {
  const session = requireSession(executionId);
  const handle = session.controls[input.control - 1];
  if (!handle) return `Error: there is no control [${input.control}] on this page`;
  const value = input.value ?? "";
  session.actions += 1;
  try {
    switch (input.action) {
      case "click":
        await handle.click({ timeout: ACTION_TIMEOUT_MS });
        break;
      case "fill":
        await handle.fill(value, { timeout: ACTION_TIMEOUT_MS });
        break;
      case "select":
        await handle.selectOption({ label: value }, { timeout: ACTION_TIMEOUT_MS });
        break;
      case "press":
        await handle.press(value || "Enter", { timeout: ACTION_TIMEOUT_MS });
        break;
    }
  } catch {
    return (
      `Error: could not ${input.action} [${input.control}]. It may be hidden, ` +
      `covered or disabled. The page now:\n\n${await describePage(session)}`
    );
  }
  return describePage(session);
}

/**
 * The only path to PASSING. It needs a QA node, a live browser and at least
 * one page action, and keeps a screenshot the server took itself.
 */
export async function qaRecord(
  executionId: string,
  nodeId: string,
  input: { criterion: string; outcome: CriterionOutcome; observed: string },
): Promise<string> {
  const node = await prisma.node.findFirst({
    where: { id: nodeId, executionId, type: NodeType.QA },
    select: { id: true },
  });
  if (!node) return "Error: only QA can record a result";
  const session = requireSession(executionId);
  if (session.actions === 0) {
    return "Error: open the app and check the criterion before recording a result";
  }

  const recorded = await recordCriterion({
    projectId: session.projectId,
    label: input.criterion,
    outcome: input.outcome,
    observed: input.observed,
    reportId: session.reportId,
    snapshotHash: session.snapshotHash,
  });
  if (!recorded) return `Error: there is no criterion ${input.criterion}`;

  try {
    const image = await session.page.screenshot({ timeout: 10_000 });
    await saveEvidenceScreenshot(
      session.projectId,
      session.reportId,
      Buffer.from(image),
      `criterion-${recorded.position}.png`,
    );
  } catch {
    // The verdict stands without a picture.
  }

  const left = await uncheckedLabels(session.projectId);
  return `${criterionLabel(recorded)} recorded as ${input.outcome}. ${
    left.length > 0 ? `Still to check: ${left.join(", ")}` : "All criteria checked."
  }`;
}

export async function uncheckedLabels(projectId: string): Promise<string[]> {
  return (await listCriteria(projectId))
    .filter((criterion) => criterion.outcome === null)
    .map(criterionLabel);
}
