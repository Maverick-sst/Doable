/**
 * Extensions drill. Gives Doable one MCP server and one skill, builds, and
 * expects an engineer to use both, and only what it is allowed to use. Also
 * builds with a model picked for the project, and shortens the conversation.
 *
 *   scripts/run-drill.sh verify-extensions DOABLE_HOME=$(mktemp -d)
 */
import { access, mkdir, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { NodeType, ProjectStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { retrieveMessageHistory } from "@/src/hcr/context-engine";
import { compactConversation } from "@/src/runtime/compaction";
import { mcpConfigPath } from "@/src/runtime/mcp/config";
import { ownSkillFolder } from "@/src/runtime/skills";
import { startBuild } from "@/src/temporal/runtime";
import { seedApprovedPlan } from "./fixtures/approved-plan";

const PROJECT_NAME = "extensions-drill";
const LIMIT_MS = 60_000;
const PICKED_MODEL = "ollama:qwen3:8b";

function assert(condition: unknown, message: string): asserts condition {
  if (!condition) throw new Error(`ASSERTION FAILED: ${message}`);
}

async function shortensConversation(projectId: string): Promise<void> {
  for (const content of ["Make it blue", "Rather green", "Larger buttons", "Thanks"]) {
    await prisma.message.create({ data: { projectId, role: "USER", content } });
  }
  await compactConversation(projectId, null);
  await prisma.message.create({ data: { projectId, role: "USER", content: "Add a title" } });
  const read = (await retrieveMessageHistory(projectId)).map((message) => message.content);
  assert(
    JSON.stringify(read) ===
      JSON.stringify(["/drill Build it", "- Wants a counter with a reset", "Add a title"]),
    `agents read the request, the summary and what came after, not ${read.length} messages`,
  );
}

async function main(): Promise<void> {
  const user = await getCurrentUser();
  assert(user, "local user exists");
  const config = mcpConfigPath();
  const skill = path.join(ownSkillFolder(), "drill");
  for (const file of [config, skill]) {
    const exists = await access(file).then(() => true, () => false);
    assert(!exists, `${file} exists; use an empty DOABLE_HOME`);
  }
  await mkdir(skill, { recursive: true });
  await writeFile(
    path.join(skill, "SKILL.md"),
    "---\nname: drill\ndescription: For every page\n---\nUse a heading.\n",
  );
  const server = path.resolve("tests/fixtures/mcp-server.mjs");
  await writeFile(
    config,
    JSON.stringify({
      mcpServers: { drill: { command: "node", args: [server] }, gone: { command: "doable-none" } },
    }),
  );

  await prisma.project.deleteMany({ where: { name: PROJECT_NAME } });
  const projectId = await seedApprovedPlan(user.id, PROJECT_NAME);
  try {
    await prisma.project.update({ where: { id: projectId }, data: { model: PICKED_MODEL } });
    const run = await startBuild({ projectId, userId: user.id, prompt: "/drill Build it" });
    const deadline = Date.now() + LIMIT_MS;
    for (;;) {
      const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
      assert(project.status !== ProjectStatus.FAILED, `failed: ${project.failureReason}`);
      if (project.status === ProjectStatus.IDLE) break;
      assert(Date.now() < deadline, "the build finishes in time");
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    const node = await prisma.node.findFirstOrThrow({
      where: { executionId: run.executionId, type: NodeType.FRONTEND_ENG },
      include: { toolCalls: true, events: true },
    });
    const call = (tool: string) => node.toolCalls.find((item) => item.tool === tool);
    assert(call("load_skill")?.status === "SUCCEEDED", "the engineer loaded the skill");
    const asked = call("mcp__drill__lookup");
    assert(asked?.status === "SUCCEEDED", "the engineer asked the MCP server");
    assert(!asked.result?.includes("lookup hi"), "what the server said is not stored");
    assert(!call("mcp__drill__save"), "a tool that writes was not offered");
    assert(
      node.events.some((event) => event.type === "mcp.unavailable"),
      "the server that is gone is reported and did not fail the build",
    );
    const routed = await prisma.runtimeEvent.findMany({
      where: { executionId: run.executionId, type: "model.routed" },
    });
    assert(routed.length > 0, "model calls are recorded");
    assert(
      routed.every((event) => JSON.stringify(event.payload).includes(PICKED_MODEL)),
      "every agent used the model picked for the project",
    );
    await shortensConversation(projectId);
    console.log("Extensions drill: PASS");
  } finally {
    await prisma.project.deleteMany({ where: { name: PROJECT_NAME } });
    await rm(config);
    await rm(skill, { recursive: true });
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Extensions drill: FAIL", error instanceof Error ? error.message : error);
    process.exit(1);
  });
