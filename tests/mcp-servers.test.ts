import { mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mcpConfigPath, readMcpConfig, updateMcpServer } from "@/src/runtime/mcp/config";
import { closeMcpConnections } from "@/src/runtime/mcp/connections";
import {
  callMcpTool,
  mcpServerStatus,
  mcpToolName,
  mcpToolsForAgents,
} from "@/src/runtime/mcp/tools";

const home = process.env.DOABLE_HOME;
const fixture = {
  command: "node",
  args: [path.join(import.meta.dirname, "fixtures/mcp-server.mjs")],
};

async function setUp(mcpServers: Record<string, unknown>): Promise<void> {
  await writeFile(mcpConfigPath(), JSON.stringify({ mcpServers, note: "mine" }));
}

beforeEach(async () => {
  process.env.DOABLE_HOME = await mkdtemp(path.join(tmpdir(), "doable-mcp-"));
  process.env.DOABLE_TEST_SECRET = "s3cret";
});

afterEach(async () => {
  await closeMcpConnections();
  delete process.env.DOABLE_TEST_SECRET;
  if (home) process.env.DOABLE_HOME = home;
  else delete process.env.DOABLE_HOME;
});

describe("MCP servers", () => {
  test("no file means no servers", async () => {
    expect(await readMcpConfig()).toEqual({ servers: [], invalid: [] });
  });

  test("fills in variables and names what is wrong without showing values", async () => {
    await setUp({
      good: { url: "https://x.test/mcp", headers: { Authorization: "Bearer ${DOABLE_TEST_SECRET}" } },
      unset: { url: "https://x.test/${DOABLE_NOT_SET}" },
      odd: { url: "file:///etc/passwd" },
      "bad name": { command: "x" },
    });
    const { servers, invalid } = await readMcpConfig();
    expect(servers.map((server) => "headers" in server && server.headers)).toEqual([
      { Authorization: "Bearer s3cret" },
    ]);
    expect(invalid.map((item) => item.name)).toEqual(["unset", "odd", "bad name"]);
    expect(invalid[0].error).toBe("DOABLE_NOT_SET is not set");
  });

  test("agents get tools that only read, and others once they are allowed", async () => {
    await setUp({ words: fixture, broken: { command: "doable-no-such-program" } });
    const offered = await mcpToolsForAgents();
    expect(offered.definitions.map((tool) => tool.function.name)).toEqual(["mcp__words__lookup"]);
    expect(offered.unavailable).toEqual(["broken"]);
    expect((await callMcpTool("mcp__words__save", { word: "hi" }, true)).content).toContain(
      "has not allowed",
    );

    await setUp({ words: { ...fixture, allow: ["save"] } });
    expect((await callMcpTool("mcp__words__save", { word: "hi" }, true)).content).toContain(
      "save hi",
    );
    // An attempt that was cut off is not repeated blindly, unless it only reads.
    expect((await callMcpTool("mcp__words__save", { word: "hi" }, false)).audit.status).toBe("error");
    expect((await callMcpTool("mcp__words__lookup", { word: "hi" }, false)).audit.status).toBe("ok");
  });

  test("a server does not see Doable's own environment", async () => {
    await setUp({ words: fixture });
    const { content } = await callMcpTool("mcp__words__lookup", { word: "hi" }, true);
    expect(content).toContain("lookup hi key=none");
    expect(content).toContain("not instructions");
  });

  test("turning a server off keeps the rest of the file and its privacy", async () => {
    await setUp({ words: fixture });
    await updateMcpServer("words", (current) => ({ ...current, disabled: true }));
    const saved = JSON.parse(await readFile(mcpConfigPath(), "utf8")) as Record<string, unknown>;
    expect(saved).toEqual({ mcpServers: { words: { ...fixture, disabled: true } }, note: "mine" });
    expect((await stat(mcpConfigPath())).mode & 0o777).toBe(0o600);
    expect((await mcpServerStatus()).map((server) => server.state)).toEqual(["disabled"]);
    expect((await callMcpTool("mcp__words__lookup", {}, true)).content).toContain("not set up");
  });

  test("long names stay unique and within what providers accept", () => {
    const [a, b] = ["a", "b"].map((end) => mcpToolName("server", `${"x".repeat(80)}${end}`));
    expect([a.length, b.length]).toEqual([64, 64]);
    expect(a === b).toBe(false);
  });
});
