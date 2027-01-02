// @ts-check
import { existsSync, readFileSync, statfsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { findExecutable, run } from "./processes.mjs";

/** @typedef {{ status: import("./ui.mjs").Status, label: string, detail: string, fix?: string }} Check */
/**
 * @typedef {{
 *   platform: string, arch: string, node: string, memoryGb: number, freeGb: number,
 *   sandbox: "ready" | "missing" | "blocked" | "unsupported", userServices: boolean,
 *   browser: string | null, docker: "ready" | "missing" | "stopped" | "denied" | "no-compose",
 *   packages: string,
 * }} Facts
 */

const NEEDED_GB = 3;
const SUGGESTED_MEMORY_GB = 6;
const PROBE_TIMEOUT_MS = 10_000;
// The same places where the checks look: src/runtime/verification/evidence.ts.
const BROWSERS = [
  "/usr/bin/google-chrome",
  "/usr/bin/google-chrome-stable",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/opt/google/chrome/chrome",
];
const OTHER_BROWSERS = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
  "/snap/bin/chromium",
];

/** @param {NodeJS.ProcessEnv | Record<string, string>} settings */
export function findBrowser(settings) {
  const known = [settings.DOABLE_BROWSER_PATH, ...BROWSERS, ...OTHER_BROWSERS];
  return known.find((file) => file && existsSync(file)) ?? null;
}

/** @returns {Promise<Facts["docker"]>} */
export async function dockerState() {
  if (!findExecutable("docker")) return "missing";
  const info = await run("docker", ["info", "--format", "{{.ServerVersion}}"], {
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  if (/permission denied/i.test(info.output)) return "denied";
  if (info.code !== 0) return "stopped";
  const compose = await run("docker", ["compose", "version"], { timeoutMs: PROBE_TIMEOUT_MS });
  return compose.code === 0 ? "ready" : "no-compose";
}

/** @returns {Promise<Facts["sandbox"]>} */
async function sandboxState() {
  if (process.platform !== "linux") return "unsupported";
  const bwrap = process.env.DOABLE_BWRAP ?? findExecutable("bwrap");
  if (!bwrap) return "missing";
  const probe = await run(bwrap, ["--unshare-all", "--ro-bind", "/", "/", "--", "/bin/sh", "-c", ":"], {
    timeoutMs: PROBE_TIMEOUT_MS,
  });
  return probe.code === 0 ? "ready" : "blocked";
}

/** @param {string} folder a path that may not exist yet */
function freeGigabytes(folder) {
  let existing = folder;
  while (!existsSync(existing)) existing = path.dirname(existing);
  const { bavail, bsize } = statfsSync(existing);
  return (Number(bavail) * Number(bsize)) / 1e9;
}

function packageInstaller() {
  const installers = [
    ["apt-get", "sudo apt install"],
    ["dnf", "sudo dnf install"],
    ["pacman", "sudo pacman -S"],
    ["zypper", "sudo zypper install"],
  ];
  return installers.find(([name]) => findExecutable(name))?.[1] ?? "your package manager:";
}

/**
 * @param {{ directory: string, app: string, settings: Record<string, string> }} input
 * @returns {Promise<Facts>}
 */
export async function readMachine({ directory, app, settings }) {
  const [sandbox, docker, services] = await Promise.all([
    sandboxState(),
    dockerState(),
    run("systemctl", ["--user", "show-environment"], { timeoutMs: PROBE_TIMEOUT_MS }),
  ]);
  const wsl = process.platform === "linux" && /microsoft/i.test(readFileSync("/proc/version", "utf8"));
  return {
    platform: wsl ? "wsl" : process.platform,
    arch: process.arch,
    node: process.versions.node,
    memoryGb: os.totalmem() / 1e9,
    freeGb: Math.min(freeGigabytes(directory), freeGigabytes(app)),
    sandbox,
    docker,
    userServices: services.code === 0,
    browser: findBrowser(settings),
    packages: packageInstaller(),
  };
}

const SYSTEMS = /** @type {Record<string, string>} */ ({ linux: "Linux", darwin: "macOS", wsl: "Linux (WSL)" });

/** What the facts mean for someone who wants to build apps. @param {Facts} facts @returns {Check[]} */
export function judgeMachine(facts) {
  /** @type {Check[]} */
  const checks = [];
  const system = SYSTEMS[facts.platform];
  const supported = system && ["x64", "arm64"].includes(facts.arch);
  checks.push(
    supported
      ? { status: "ok", label: "System", detail: `${system}, ${facts.arch}` }
      : {
          status: "fail",
          label: "System",
          detail: `${facts.platform}, ${facts.arch} is not supported`,
          fix:
            facts.platform === "win32"
              ? "Run Doable inside WSL 2: https://learn.microsoft.com/windows/wsl/install"
              : "Doable runs on Linux and macOS, on x64 and arm64.",
        },
  );
  checks.push({ status: "ok", label: "Node", detail: facts.node });
  const free = `${Math.floor(facts.freeGb)} GB free`;
  checks.push(
    facts.freeGb >= NEEDED_GB
      ? { status: "ok", label: "Disk", detail: free }
      : { status: "fail", label: "Disk", detail: free, fix: `Doable needs ${NEEDED_GB} GB. Free some space.` },
  );
  const memory = `${Math.round(facts.memoryGb)} GB`;
  checks.push(
    facts.memoryGb >= SUGGESTED_MEMORY_GB
      ? { status: "ok", label: "Memory", detail: memory }
      : { status: "warn", label: "Memory", detail: `${memory}; builds will be slow below ${SUGGESTED_MEMORY_GB} GB` },
  );

  const sandbox = {
    ready: /** @type {Check} */ ({ status: "ok", label: "Sandbox", detail: "bubblewrap" }),
    missing: /** @type {Check} */ ({
      status: "warn",
      label: "Sandbox",
      detail: "missing; apps can be built, but not checked or deployed",
      fix: `Install it: ${facts.packages} bubblewrap`,
    }),
    blocked: /** @type {Check} */ ({
      status: "warn",
      label: "Sandbox",
      detail: "bubblewrap is installed but may not run; apps cannot be checked or deployed",
      fix: "Your system blocks user namespaces. On Ubuntu, give bwrap an AppArmor profile that allows them.",
    }),
    unsupported: /** @type {Check} */ ({
      status: "warn",
      label: "Sandbox",
      detail: "needs Linux; apps can be built, but not checked or deployed",
      fix: "A Kubernetes cluster can run the checks: see docs/guide.md.",
    }),
  }[facts.sandbox];
  checks.push(sandbox);
  if (facts.sandbox === "ready" && !facts.userServices) {
    checks.push({
      status: "warn",
      label: "Deployment",
      detail: "needs systemd user services, which are not running here",
    });
  }
  checks.push(
    facts.browser
      ? { status: "ok", label: "Browser", detail: path.basename(facts.browser) }
      : {
          status: "warn",
          label: "Browser",
          detail: "no Chrome or Chromium; apps cannot be tested in a browser",
          fix: "Install Chrome, or set DOABLE_BROWSER_PATH to a Chromium.",
        },
  );
  return checks;
}

/** @param {Facts["docker"]} docker */
export function describeDocker(docker) {
  return {
    ready: "running",
    missing: "not installed",
    stopped: "installed, but not running",
    denied: "running, but this user may not use it",
    "no-compose": "running, but without the compose plugin",
  }[docker];
}
