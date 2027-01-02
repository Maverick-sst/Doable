// @ts-check
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runOrFail } from "./processes.mjs";

/** The command is part of the app's folder. */
export const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** @returns {string} */
export function appVersion() {
  return JSON.parse(readFileSync(path.join(APP, "package.json"), "utf8")).version;
}

const INSTALLED_FROM = ["package.json", "bun.lock", "prisma/schema.prisma"];
const BUILT_FROM = [
  ...INSTALLED_FROM,
  "app", "components", "lib", "public", "src",
  "next.config.ts", "postcss.config.mjs", "proxy.ts", "tsconfig.json",
];

/** Names and contents of files, folders included. @param {string} root @param {string[]} entries */
export function fingerprint(root, entries) {
  const hash = createHash("sha256");
  const visit = (/** @type {string} */ relative) => {
    const file = path.join(root, relative);
    if (!existsSync(file)) return;
    const children = readdirSync(path.dirname(file), { withFileTypes: true });
    const entry = children.find((child) => child.name === path.basename(file));
    if (entry?.isDirectory()) {
      for (const name of readdirSync(file).sort()) visit(path.join(relative, name));
    } else if (entry?.isFile()) {
      hash.update(`${relative}\0`).update(readFileSync(file)).update("\0");
    }
  };
  entries.forEach(visit);
  return hash.digest("hex");
}

/** @param {string} file @param {string} value */
function matches(file, value) {
  return existsSync(file) && readFileSync(file, "utf8") === value;
}

/**
 * Installs dependencies and builds the app, each only when something changed.
 * @param {string} bun
 * @param {import("./ui.mjs").Ui} ui
 */
export async function prepareApp(bun, ui) {
  const env = { ...process.env, PATH: `${path.dirname(bun)}${path.delimiter}${process.env.PATH}` };
  const cache = path.join(APP, "node_modules", ".cache");
  const installed = path.join(cache, "doable-installed");
  const wanted = fingerprint(APP, INSTALLED_FROM);
  if (!matches(installed, wanted)) {
    await ui.step("Dependencies", async (progress) => {
      const options = { cwd: APP, env };
      progress("installing");
      await runOrFail("Installing the dependencies", bun, ["install", "--frozen-lockfile"], options);
      progress("preparing the database client");
      await runOrFail("Preparing the database client", process.execPath, [prismaCli(), "generate"], options);
      mkdirSync(cache, { recursive: true });
      writeFileSync(installed, wanted);
    });
  }

  const built = path.join(APP, ".next", "doable-built");
  const source = fingerprint(APP, BUILT_FROM);
  if (!matches(built, source) || !existsSync(path.join(APP, ".next", "BUILD_ID"))) {
    await ui.step("App", async (progress) => {
      progress("building, about a minute");
      const next = path.join(APP, "node_modules", "next", "dist", "bin", "next");
      await runOrFail("Building the app", process.execPath, [next, "build"], {
        cwd: APP,
        env: { ...env, NEXT_TELEMETRY_DISABLED: "1" },
      });
      writeFileSync(built, source);
    }, () => "built");
  } else {
    ui.line("ok", "App", "up to date");
  }
}

export const prismaCli = () => path.join(APP, "node_modules", "prisma", "build", "index.js");
