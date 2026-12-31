import { ArtifactType, NodeType, ProjectStatus, WorkflowType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { createArtifact } from "@/src/runtime/artifacts/create-artifact";
import { createProjectFile } from "@/src/runtime/files";

const BROKEN_SCRIPT = "// The click handler was never written.\n";
const WORKING_SCRIPT = `let count = 0;
document.querySelector("button").onclick = () => {
  count += 1;
  document.querySelector("#count").textContent = "Count: " + count;
};
`;

const FILES = {
  "package.json": JSON.stringify({
    name: "clicker",
    private: true,
    type: "module",
    scripts: { build: "node --check public/app.js", start: "node server.mjs" },
  }),
  "server.mjs": `import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
createServer(async (request, response) => {
  const script = request.url === "/app.js";
  response.setHeader("content-type", script ? "text/javascript" : "text/html");
  response.end(await readFile(script ? "public/app.js" : "public/index.html"));
}).listen(Number(process.env.PORT), process.env.HOST);
`,
  "public/index.html":
    '<!doctype html><title>Clicker</title><h1>Clicker</h1><p id="count">Count: 0</p>' +
    '<button>Add</button><script src="/app.js"></script>',
};

/**
 * A finished build of a one-page counter with an approved PRD. `working: false`
 * leaves out the click handler, which only someone using the app can notice.
 */
export async function seedClicker(
  userId: string,
  name: string,
  options: { working: boolean; files?: Record<string, string> },
): Promise<{ projectId: string; executionId: string; engineerId: string }> {
  await prisma.project.deleteMany({ where: { name } });
  const project = await prisma.project.create({
    data: { name, userId, status: ProjectStatus.IDLE },
  });
  await prisma.projectMemory.create({
    data: {
      projectId: project.id,
      domain: "FULL_STACK_APPLICATION",
      requirements: {},
      techStack: {},
      summary: "What was built",
    },
  });
  const workflow = await prisma.workflow.create({
    data: { projectId: project.id, type: WorkflowType.HCR, status: "COMPLETED" },
  });
  const execution = await prisma.execution.create({
    data: { workflowId: workflow.id, status: "COMPLETED" },
  });
  const nodes = await Promise.all(
    [NodeType.PRD_REVIEWER, NodeType.FRONTEND_ENG].map((type, order) =>
      prisma.node.create({
        data: { executionId: execution.id, type, status: "COMPLETED", order },
      }),
    ),
  );
  await createArtifact({
    projectId: project.id,
    workflowId: workflow.id,
    type: ArtifactType.DISCOVERY_REQUIREMENT,
    producedBy: NodeType.DISCOVERY,
    content: { projectIntent: { summary: "A counter" } },
  });
  await createArtifact({
    projectId: project.id,
    workflowId: workflow.id,
    executionId: execution.id,
    nodeId: nodes[0].id,
    type: ArtifactType.APPROVED_PRD,
    producedBy: NodeType.PRD_REVIEWER,
    validationStatus: "VALID",
    content: {
      validatedRequirements: [
        {
          feature: "Counter",
          acceptanceCriteria: ["The page is titled Clicker", "Add raises the count by one"],
          priority: "must-have",
          complexity: "low",
        },
        {
          feature: "Privacy",
          acceptanceCriteria: ["The server keeps no logs"],
          priority: "nice-to-have",
          complexity: "low",
        },
      ],
      clarifiedScope: { inScope: ["Counter"], outOfScope: [], deferredToLater: [] },
      resolvedAmbiguities: [],
      implementationReadyPlan: [
        { phase: "1", description: "Build", deliverables: ["UI"], blockers: [] },
      ],
      estimatedComplexity: "low",
      approvalNotes: "Drill",
    },
  });
  for (const [file, content] of Object.entries({
    ...FILES,
    "public/app.js": options.working ? WORKING_SCRIPT : BROKEN_SCRIPT,
    ...options.files,
  })) {
    await createProjectFile({ projectId: project.id, path: file, content });
  }
  return { projectId: project.id, executionId: execution.id, engineerId: nodes[1].id };
}
