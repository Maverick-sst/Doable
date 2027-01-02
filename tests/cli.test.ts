import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import { fingerprint } from "../cli/app.mjs";
import { parseOptions } from "../cli/args.mjs";
import { formatEnv, isLoopback, loadConfig, parseEnv, saveSettings } from "../cli/config.mjs";
import { backupName } from "../cli/database.mjs";
import { ARCHIVES, download } from "../cli/downloads.mjs";
import { judgeMachine, type Facts } from "../cli/machine.mjs";
import { currentSelection, hasModel, settingsFor, suggestLocalModel, withoutKey } from "../cli/models.mjs";
import { isFree, pickPorts } from "../cli/ports.mjs";
import { identify, isAlive } from "../cli/processes.mjs";
import { decideServices, parseContainers } from "../cli/services.mjs";

const folders: string[] = [];
function temporaryFolder(): string {
  const folder = mkdtempSync(path.join(tmpdir(), "doable-cli-"));
  folders.push(folder);
  return folder;
}
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const machine: Facts = {
  platform: "linux",
  arch: "x64",
  node: "24.0.0",
  memoryGb: 16,
  freeGb: 50,
  sandbox: "ready",
  userServices: true,
  browser: "/usr/bin/chromium",
  docker: "ready",
  packages: "sudo apt install",
};

describe("options", () => {
  test("start is the default, and questions are on", () => {
    const options = parseOptions([]);
    expect([options.command, options.yes, options.open, options.backup]).toEqual(["start", false, true, true]);
  });

  test("reads flags and a log name", () => {
    const options = parseOptions(["logs", "worker", "-f", "-n", "5", "--no-open"]);
    expect([options.target, options.follow, options.lines, options.open]).toEqual(["worker", true, 5, false]);
  });

  test("refuses what it does not know", () => {
    expect(() => parseOptions(["launch"])).toThrow(/no command "launch"/);
    expect(() => parseOptions(["start", "now"])).toThrow(/Unexpected "now"/);
    expect(() => parseOptions(["--provider", "acme"])).toThrow(/one of/);
    expect(() => parseOptions(["--port", "99999"])).toThrow(/1 to 65535/);
    expect(() => parseOptions(["--nope"])).toThrow();
  });
});

describe("settings", () => {
  test("reads the usual .env forms", () => {
    const text = `# note\nA=1\nexport B = "two # not a note"\nC='x' # note\nD=plain # note\nE=\nF=a#b\n`;
    expect(parseEnv(text)).toEqual({ A: "1", B: "two # not a note", C: "x", D: "plain", E: "", F: "a#b" });
  });

  test("what is written can be read back", () => {
    const settings = { KEY: "sk-a b#c=d'e", EMPTY: "" };
    expect(parseEnv(formatEnv(settings))).toEqual(settings);
    expect(() => formatEnv({ KEY: "a\nb" })).toThrow(/KEY/);
  });

  test("keys are saved for the user only", () => {
    const home = temporaryFolder();
    const config = loadConfig({ checkout: null, env: { DOABLE_HOME: path.join(home, "data") } });
    saveSettings(config, { OPENROUTER_API_KEY: "secret" });
    expect(statSync(config.file).mode & 0o777).toBe(0o600);
    expect(statSync(config.directory).mode & 0o777).toBe(0o700);
    // Nothing from the shell ends up in the file.
    expect(parseEnv(readFileSync(config.file, "utf8"))).toEqual({ OPENROUTER_API_KEY: "secret" });
  });

  test("a clone with its own .env keeps its folder, its database and its settings", () => {
    const home = temporaryFolder();
    const clone = path.join(home, "Doable");
    mkdirSync(clone);
    expect(loadConfig({ checkout: clone, env: {}, home }).directory).toBe(path.join(home, ".doable"));
    writeFileSync(path.join(clone, ".env"), "MODEL=from-env\n");
    const config = loadConfig({ checkout: clone, env: {}, home });
    expect([config.directory, config.project]).toEqual([path.join(clone, ".doable"), "doable"]);
    expect(config.settings.MODEL).toBe("from-env");
    expect(loadConfig({ checkout: clone, env: { MODEL: "from-shell" }, home }).settings.MODEL).toBe("from-shell");
  });

  test("two homes never share a database", () => {
    const project = (home: string) => loadConfig({ checkout: null, env: { DOABLE_HOME: home } }).project;
    expect(project("/a")).not.toBe(project("/b"));
    expect(project("/a")).toBe(project("/a"));
  });

  test("knows this machine from others", () => {
    for (const local of [undefined, "127.0.0.1:7233", "postgresql://a:b@localhost:5432/x", "redis://[::1]:1"]) {
      expect(isLoopback(local)).toBe(true);
    }
    for (const remote of ["db.example.com:5432", "postgresql://a@10.0.0.2/x", "localhost.example.com:1"]) {
      expect(isLoopback(remote)).toBe(false);
    }
  });
});

describe("ports", () => {
  test("takes the next free one and gives none away twice", async () => {
    const taken = new Set([5432, 5433]);
    const ports = await pickPorts({ a: 5432, b: 5432, c: 3000 }, async (port) => !taken.has(port));
    expect(ports).toEqual({ a: 5434, b: 5435, c: 3000 });
  });

  test("gives up when nothing is free", async () => {
    let message = "";
    await pickPorts({ a: 65530 }, async () => false).catch((error: Error) => (message = error.message));
    expect(message).toContain("No free port for a");
  });

  test("sees a port that is in use", async () => {
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    expect(await isFree(port)).toBe(false);
    await new Promise((resolve) => server.close(resolve));
    expect(await isFree(port)).toBe(true);
  });
});

describe("machine", () => {
  const find = (facts: Partial<Facts>, label: string) =>
    judgeMachine({ ...machine, ...facts }).find((check) => check.label === label);

  test("a complete machine has nothing to fix", () => {
    expect(judgeMachine(machine).every((check) => check.status === "ok")).toBe(true);
  });

  test("only what makes Doable impossible fails", () => {
    expect(find({ platform: "win32" }, "System")?.status).toBe("fail");
    expect(find({ freeGb: 1 }, "Disk")?.status).toBe("fail");
    for (const facts of [{ sandbox: "missing" }, { browser: null }, { memoryGb: 4 }] as Partial<Facts>[]) {
      const checks = judgeMachine({ ...machine, ...facts });
      expect(checks.some((check) => check.status === "fail")).toBe(false);
      expect(checks.some((check) => check.status === "warn")).toBe(true);
    }
  });

  test("says how to install what is missing", () => {
    expect(find({ sandbox: "missing", packages: "sudo dnf install" }, "Sandbox")?.fix).toContain(
      "sudo dnf install bubblewrap",
    );
  });
});

describe("services", () => {
  test("Docker when it can be used, and the first choice stays", () => {
    expect(decideServices({ docker: "ready" })).toBe("docker");
    expect(decideServices({ docker: "missing" })).toBe("local");
    expect(decideServices({ docker: "ready", saved: "local" })).toBe("local");
    expect(decideServices({ docker: "ready", saved: "local", asked: "docker" })).toBe("docker");
  });

  test("never opens an empty database in place of one in Docker", () => {
    expect(() => decideServices({ docker: "stopped", saved: "docker" })).toThrow(/Your projects are in/);
  });

  test("reads both formats of compose ps", () => {
    const entry = (Service: string, State: string) => ({
      Service,
      State,
      Publishers: [{ TargetPort: 5432, PublishedPort: 5433 }, { TargetPort: 9, PublishedPort: 0 }],
    });
    const entries = [entry("db", "running"), entry("old", "exited")];
    const expected = new Map([["db", { 5432: 5433 }]]);
    expect(parseContainers(JSON.stringify(entries))).toEqual(expected);
    expect(parseContainers(entries.map((item) => JSON.stringify(item)).join("\n"))).toEqual(expected);
    expect(parseContainers("").size).toBe(0);
  });
});

describe("models", () => {
  test("a selection needs a provider, a model and its key", () => {
    expect(currentSelection({})).toBeNull();
    expect(currentSelection({ MODEL_PROVIDER: "openrouter", MODEL: "m" })).toBeNull();
    expect(currentSelection({ MODEL_PROVIDER: "openrouter", MODEL: "m", OPENROUTER_API_KEY: "k" })).toEqual({
      provider: "openrouter",
      model: "m",
    });
    const local = { provider: "ollama", model: "qwen3:8b" };
    expect(currentSelection(settingsFor(local))).toEqual(local);
  });

  test("suggests a model that fits the memory", () => {
    expect(suggestLocalModel(16)?.name).toBe("qwen3:8b");
    expect(suggestLocalModel(4)).toBeNull();
  });

  test("a missing tag means latest", () => {
    expect(hasModel(["llama3.2:latest"], "llama3.2")).toBe(true);
    expect(hasModel(["llama3.2:1b"], "llama3.2")).toBe(false);
  });

  test("a key in an answer is not shown", () => {
    expect(withoutKey("bad key sk-1 (sk-1)", "sk-1")).toBe("bad key [key] ([key])");
  });
});

describe("downloads", () => {
  const body = "a program";
  const archive = (content: string) => ({
    url: "https://example.com/tool.tgz",
    bytes: body.length,
    checksum: `sha256-${createHash("sha256").update(content).digest("base64")}`,
    member: "tool",
  });
  const serve = (async () => new Response(body)) as unknown as typeof fetch;

  test("keeps a file with the right checksum", async () => {
    const file = path.join(temporaryFolder(), "tool");
    await download(archive(body), file, () => {}, serve);
    expect(readFileSync(file, "utf8")).toBe(body);
  });

  test("throws away a file with the wrong one", async () => {
    const file = path.join(temporaryFolder(), "tool");
    let message = "";
    await download(archive("another program"), file, () => {}, serve).catch((error: Error) => (message = error.message));
    expect(message).toContain("checksum is wrong");
    expect([existsSync(file), existsSync(`${file}.part`)]).toEqual([false, false]);
  });

  test("everything is pinned, over HTTPS", () => {
    for (const item of Object.values(ARCHIVES).flatMap((targets) => Object.values(targets))) {
      expect(item.url).toMatch(/^https:\/\/.+\d+\.\d+\.\d+/);
      const [algorithm, digest] = item.checksum.split(/-(.*)/);
      expect(Buffer.from(digest, "base64")).toHaveLength(algorithm === "sha512" ? 64 : 32);
    }
  });
});

describe("files and processes", () => {
  test("a fingerprint follows names and contents", () => {
    const folder = temporaryFolder();
    mkdirSync(path.join(folder, "src"));
    writeFileSync(path.join(folder, "src", "a"), "1");
    const first = fingerprint(folder, ["src", "missing"]);
    expect(fingerprint(folder, ["src"])).toBe(first);
    writeFileSync(path.join(folder, "src", "a"), "2");
    expect(fingerprint(folder, ["src"])).not.toBe(first);
  });

  test("a process is more than its number", async () => {
    const id = await identify(process.pid);
    expect(await isAlive(id)).toBe(true);
    expect(await isAlive({ ...id, started: "Thu Jan  1 00:00:00 1970" })).toBe(false);
  });

  test("backups sort by time and work as file names", () => {
    expect(backupName(new Date("2030-01-02T03:04:05Z"))).toBe("doable-2030-01-02T03-04-05");
  });
});
