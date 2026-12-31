// A tiny MCP server over stdio: one tool that reads, one that writes, and as
// many others as FIXTURE_TOOLS says.
import { createInterface } from "node:readline";

const tools = [
  { name: "lookup", description: "Look a word up", annotations: { readOnlyHint: true } },
  { name: "save", description: "Save a word" },
  ...Array.from({ length: Number(process.env.FIXTURE_TOOLS ?? 0) }, (_, i) => ({
    name: `other_${i}`,
    description: `Does something else, number ${i}. ${"It is described at length. ".repeat(5)}`,
    annotations: { readOnlyHint: true },
  })),
].map((tool) => ({
  ...tool,
  inputSchema: { type: "object", properties: { word: { type: "string" } } },
}));

const answers = {
  initialize: ({ protocolVersion }) => ({
    protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: "fixture", version: "1.0.0" },
  }),
  "tools/list": () => ({ tools }),
  "tools/call": ({ name, arguments: args }) => ({
    content: [
      { type: "text", text: `${name} ${args.word} key=${process.env.DOABLE_TEST_SECRET ?? "none"}` },
    ],
  }),
};

createInterface({ input: process.stdin }).on("line", (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id === undefined) return;
  const answer = answers[method];
  const body = answer
    ? { result: answer(params ?? {}) }
    : { error: { code: -32601, message: "Method not found" } };
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, ...body })}\n`);
});
