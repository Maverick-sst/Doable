/**
 * UI drill. Uses the production build the way a person does, in a real browser:
 * idea, plan, build, code, run graph and its replay. At the same time a finished
 * app: preview, GitHub menu, deploy, commands, comparing two models, and every
 * page at phone width. Once in daylight and once at night.
 *
 *   bun run build
 *   scripts/run-drill.sh verify-ui WITH_APP=1
 *
 * UI_SHOTS=<folder> keeps screenshots.
 */
import { chromium, type Browser, type Page } from "playwright-core";
import { getCurrentUser } from "@/src/auth";
import { findBrowser } from "@/src/runtime/verification/evidence";
import { seedClicker } from "./fixtures/clicker";

const APP_URL = process.env.NEXT_PUBLIC_APP_URL ?? "http://127.0.0.1:3000";
/** Generous: four sandboxes may install packages at once. */
const LIMIT_MS = 120_000;
const SCHEMES = ["light", "dark"] as const;

type Shoot = (name: string) => Promise<void>;

async function ideaToCode(page: Page, shoot: Shoot): Promise<void> {
  const live = page.waitForResponse((response) => response.url().endsWith("/live"));
  await page.goto(APP_URL);
  await page.getByLabel("Describe what to build").fill("Build me a counter with a reset");
  await shoot("home");
  await page.getByLabel("Send").click();
  // 200 is a stream of changes, 204 means that pages have to poll.
  const expected = process.env.REDIS_URL ? 200 : 204;
  const status = (await live).status();
  if (status !== expected) throw new Error(`Live updates answered ${status}`);
  await page.getByRole("button", { name: "Looks good, build it" }).click();
  await pauseAndSteer(page, shoot);
  await page.getByLabel("Code", { exact: true }).click();
  await page.locator('button[title="package.json"]').click();
  await page.locator(".cm-content").waitFor();
  await shoot("code");
  await underTheHood(page, shoot);
}

async function previewToLive(page: Page, id: string, shoot: Shoot): Promise<void> {
  await page.goto(`${APP_URL}/projects/${id}`);
  await page.getByRole("button", { name: "Run the check" }).click();
  const app = page.frameLocator('iframe[title="Your app"]');
  await app.getByRole("button", { name: "Add" }).click();
  await app.getByText("Count: 1").waitFor();
  await shoot("preview");
  await page.getByLabel("GitHub").click();
  await page.getByRole("menuitem", { name: /Push to GitHub/ }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Deploy", exact: true }).click();
  await page.getByRole("button", { name: "Approve & deploy" }).click();
  const card = page.getByRole("region", { name: "Deployment" });
  await card.getByText("Live", { exact: true }).waitFor();
  await shoot("live");
  await readOnDemand(page);
}

/** What "/" offers, by keyboard only, and that a choice really applies. */
async function slashMenu(page: Page, shoot: Shoot): Promise<void> {
  const box = page.getByLabel("Message the agents");
  await box.fill("/");
  await page.getByRole("option", { name: /^\/compact/ }).waitFor();
  await shoot("commands");
  await box.fill("/hood");
  await box.press("Enter");
  await page.getByText("Nothing has run yet").or(page.getByLabel("Run")).first().waitFor();
  await box.fill("/mcp");
  await box.press("Enter");
  await page.getByRole("option", { name: /^Context7/ }).waitFor();
  await shoot("plugins");
  await page.keyboard.press("Escape");
  await box.fill("/model");
  await box.press("Enter");
  await page.getByLabel("Search models").fill("qwen");
  await page.getByRole("option", { name: /^qwen3:8b/ }).waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "qwen3:8b" }).waitFor();
  await box.fill("/rename Renamed by the drill");
  await box.press("Enter");
  await page.getByRole("link", { name: "Renamed by the drill" }).waitFor();
}

/** Copies the finished app with a second model and shows the two together. */
async function compareModels(page: Page, shoot: Shoot): Promise<void> {
  const box = page.getByLabel("Message the agents");
  await box.fill("/compare");
  await box.press("Enter");
  await page.getByLabel("Search compare with").fill("llama");
  await page.getByRole("option", { name: /^llama3\.2/ }).waitFor();
  await page.keyboard.press("Enter");
  await page.getByRole("heading", { name: "Compare" }).waitFor();
  await page.getByRole("region", { name: /llama3\.2/ }).waitFor();
  await page.getByLabel("Ask both for a change").fill("Add a reset button");
  await page.getByLabel("Send").click();
  // Both were changed and checked again, so both have a picture of their app.
  await page.getByRole("img", { name: /^The app built by/ }).nth(1).waitFor();
  await shoot("compare");
}

/** An agent's steps and what a check printed are only read once they are opened. */
async function readOnDemand(page: Page): Promise<void> {
  const more = page.getByRole("button", { name: /^Show \d+ steps?$/ }).last();
  const count = Number((await more.innerText()).match(/\d+/)?.[0]);
  await more.click();
  const agent = page.getByRole("button", { name: "Hide steps" }).locator("xpath=..");
  await agent.locator("ol > li").nth(count - 1).waitFor();
  await page.getByRole("tab", { name: "Checks" }).click();
  const build = page.locator("details", { has: page.locator("summary", { hasText: "build" }) });
  await build.locator("summary").click();
  await build.locator("pre", { hasText: "node --check" }).waitFor();
}

/** Holds the build, says something, and sees that an agent read it. */
async function pauseAndSteer(page: Page, shoot: Shoot): Promise<void> {
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByText("The build is paused").waitFor();
  await page.getByText("Your app is taking shape").waitFor();
  const box = page.getByLabel("Message the agents");
  await box.fill("Keep the buttons large");
  await box.press("Enter");
  await page.getByText("Not read yet").waitFor();
  await page.getByText("Pausing after this step").waitFor({ state: "hidden" });
  await shoot("paused");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByText(/^Read by /).waitFor();
}

async function underTheHood(page: Page, shoot: Shoot): Promise<void> {
  await page.getByLabel("Under the hood").click();
  const planner = page.locator(".react-flow__node", { hasText: "Planner" });
  await planner.waitFor();
  await page.locator(".react-flow__node", { hasText: "Check" }).first().waitFor();
  await planner.click();
  const details = page.getByRole("complementary", { name: "Planner details" });
  await details.getByText("What it was given").waitFor();
  await shoot("hood");
  // At the very start of the run the planner had not begun.
  await page.getByLabel("Moment in the run").press("Home");
  await details.getByText("Has not started").waitFor();
  await page.getByLabel("Moment in the run").press("End");
  await details.getByText("Finished").waitFor();
}

/** On a phone nothing may sit outside the screen, where it cannot be reached. */
async function fitsPhone(page: Page, id: string, shoot: Shoot): Promise<void> {
  // The drill comes here from a comparison.
  const comparison = new URL(page.url()).pathname;
  await page.setViewportSize({ width: 360, height: 780 });
  for (const path of ["/", `/projects/${id}`, "/settings", comparison]) {
    await page.goto(`${APP_URL}${path}`);
    if (path.includes(id)) await page.getByLabel("Close", { exact: true }).waitFor();
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    if (extra > 0) throw new Error(`${path} is ${extra}px too wide for a phone`);
    if (path.includes(id)) await shoot("phone");
    if (path === "/settings") {
      await page.getByRole("switch", { name: "Context7" }).waitFor();
      await shoot("phone-settings");
    }
  }
}

async function visit(
  browser: Browser,
  colorScheme: (typeof SCHEMES)[number],
  journey: string,
  walk: (page: Page, shoot: Shoot) => Promise<void>,
): Promise<void> {
  const page = await browser.newPage({ colorScheme, viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(LIMIT_MS);
  page.on("dialog", (dialog) => void dialog.accept());
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shoot: Shoot = async (name) => {
    const folder = process.env.UI_SHOTS;
    if (!folder) return;
    await page.waitForTimeout(1_500);
    await page.screenshot({ path: `${folder}/${colorScheme}-${name}.png` });
  };
  try {
    await walk(page, shoot);
  } catch (error) {
    // The first failure is the one worth reading.
    await shoot("failed").catch(() => undefined);
    throw error;
  }
  if (errors.length) throw new Error(`Page errors: ${errors.join("; ")}`);
  console.log(`[verify-ui] ${colorScheme}: ${journey}`);
  await page.close();
}

async function run(): Promise<void> {
  const executablePath = await findBrowser();
  if (!executablePath) throw new Error("No Chromium-family browser found");
  const user = await getCurrentUser();
  if (!user) throw new Error("No local user");
  const browser = await chromium.launch({ executablePath });
  try {
    await Promise.all(SCHEMES.map(async (colorScheme) => {
      const { projectId } = await seedClicker(user.id, `ui-drill-${colorScheme}`, {
        working: true,
      });
      // Two people at once: one starts from an idea, one goes on with an app.
      await Promise.all([
        visit(browser, colorScheme, "idea, plan, build, code, hood", ideaToCode),
        visit(
          browser,
          colorScheme,
          "preview, live, commands, comparison, phone",
          async (page, shoot) => {
            await previewToLive(page, projectId, shoot);
            await slashMenu(page, shoot);
            await compareModels(page, shoot);
            await fitsPhone(page, projectId, shoot);
          },
        ),
      ]);
    }));
  } finally {
    await browser.close();
  }
}

run().then(
  () => process.exit(0),
  (error: unknown) => {
    console.error("[verify-ui] FAILED", error);
    process.exit(1);
  },
);
