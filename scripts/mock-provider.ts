/**
 * Local test double for the Ollama provider seam. It lets the full HCR graph
 * run without spending real model tokens. Not a production server.
 *
 *   bun scripts/mock-provider.ts
 */
import { createServer } from "node:http";

type Message = {
  role: string;
  content?: string | null;
  tool_calls?: unknown[];
};

function architectureSpec() {
  return {
    projectUnderstanding: {
      oneLiner: "A tiny demo app",
      coreValue: "Proves the graph works",
      targetUser: "Developer",
      successCriteria: ["Build completes"],
    },
    architectureDecisions: {
      pattern: "SPA with local API",
      reasoning: "Smallest runnable shape",
      tradeoffs: ["Minimal"],
    },
    systemBoundaries: {
      frontend: "React + Vite",
      backend: "Node",
      database: "Postgres",
      externalServices: [],
    },
    majorImplementationAreas: ["UI", "API"],
    executionStrategy: "Create UI then API",
    risksIdentified: ["None significant"],
  };
}

function researchDossier() {
  return {
    frameworkRecommendations: [
      {
        name: "React",
        version: "latest",
        justification: "Simple UI",
        alternatives: ["Vue"],
      },
    ],
    implementationPatterns: [
      {
        area: "UI",
        recommendedPattern: "Small components",
        codePattern: "function App() {}",
        reasoning: "Clear",
      },
    ],
    libraryChoices: [
      {
        library: "react",
        purpose: "UI",
        installCommand: "npm install react",
        justification: "Required",
      },
    ],
    technicalFindings: ["Keep it small"],
    risks: [],
    projectStructure: {
      directories: ["src"],
      namingConventions: "kebab-case",
    },
  };
}

function approvedPrd() {
  return {
    validatedRequirements: [
      {
        feature: "Demo screen",
        acceptanceCriteria: ["Renders"],
        priority: "must-have",
        complexity: "low",
      },
    ],
    clarifiedScope: {
      inScope: ["Demo screen"],
      outOfScope: ["Auth"],
      deferredToLater: [],
    },
    resolvedAmbiguities: [],
    implementationReadyPlan: [
      {
        phase: "Phase 1",
        description: "Build the demo",
        deliverables: ["UI"],
        blockers: [],
      },
    ],
    estimatedComplexity: "low",
    approvalNotes: "Approved for the test",
  };
}

function executionPlan(withServer: boolean) {
  return {
    frontendTasks: [
      {
        id: "FE-001",
        title: "Create App",
        description: "Create the root component",
        filesToCreate: ["src/App.tsx"],
        filesToModify: [],
        dependencies: [],
        estimatedLines: 10,
        acceptanceCriteria: ["Renders"],
      },
    ],
    backendTasks: !withServer ? [] : [
      {
        id: "BE-001",
        title: "Create API",
        description: "Create a tiny server",
        filesToCreate: ["server/index.ts"],
        filesToModify: [],
        dependencies: [],
        estimatedLines: 10,
        acceptanceCriteria: ["Starts"],
      },
    ],
    sharedTasks: [
      {
        id: "SH-001",
        title: "Create project foundation",
        description: "Create the root configuration",
        filesToCreate: ["package.json"],
        filesToModify: [],
        dependencies: [],
        acceptanceCriteria: ["Installs"],
      },
    ],
    executionOrder: [
      { phase: 1, taskIds: ["SH-001"], canParallelize: false },
      { phase: 2, taskIds: withServer ? ["FE-001", "BE-001"] : ["FE-001"], canParallelize: true },
    ],
    projectStructure: { rootFiles: ["package.json"], directories: ["src", "server"] },
    dependencyInstallCommands: ["npm install react"],
  };
}

function changePlan() {
  return {
    summary: "The heading reads Tap Counter",
    frontendTasks: [
      {
        id: "FE-001",
        title: "Rename the heading",
        description: "Change the h1 text to Tap Counter",
        filesToModify: ["public/index.html"],
      },
    ],
    criteria: {
      add: [
        {
          feature: "Counter",
          acceptanceCriteria: ["The page is titled Tap Counter"],
          priority: "must-have",
        },
      ],
      remove: ["The page is titled Clicker"],
    },
  };
}

/** Deploy drill: a missing setting is a config fault, anything else is code. */
function deployDiagnosis(messages: Message[]) {
  const log = messages.map((message) => message.content ?? "").join("\n");
  return log.includes("Error: APP_MODE is required")
    ? {
        rootCause: "The server stops because APP_MODE is not set",
        owner: "config",
        config: { env: { APP_MODE: "live" } },
      }
    : {
        rootCause: "The server throws while starting",
        owner: "code",
        suggestedChange: "Remove the throw at the top of server.mjs",
      };
}

const MOCK_FILES = {
  SCAFFOLD: {
    path: "package.json",
    content: `${JSON.stringify(
      {
        name: "demo",
        private: true,
        scripts: {
          build: "node --check server/index.ts",
          start: "node server/index.ts",
        },
      },
      null,
      2,
    )}\n`,
  },
  FRONTEND: {
    path: "src/App.tsx",
    content: "export default function App() { return <main>Hello</main>; }\n",
  },
  BACKEND: { path: "server/index.ts", content: "console.log('server');\n" },
} as const;

function nodeKind(messages: Message[]): string {
  const system = messages.find((message) => message.role === "system")?.content ?? "";
  if (system.includes("requirement discovery agent")) return "DISCOVERY";
  if (system.includes("Principal Software Architect")) return "ARCHITECT";
  if (system.includes("Senior Technical Researcher")) return "RESEARCH";
  if (system.includes("Product Manager and Requirements Engineer")) return "PRD";
  if (system.includes("Staff Software Engineer")) return "PLANNER";
  if (system.includes("Senior Change Planner")) return "CHANGE_PLANNER";
  if (system.includes("Senior Platform Engineer")) return "SCAFFOLD";
  if (system.includes("Senior Frontend Engineer")) return "FRONTEND";
  if (system.includes("Senior Backend Engineer")) return "BACKEND";
  if (system.includes("Senior Repair Engineer")) return "REPAIR";
  if (system.includes("You are a QA Engineer")) return "QA";
  if (system.includes("You are a Deployment Engineer")) return "DEPLOYER";
  if (system.includes("CONVERSATION SUMMARY")) return "SUMMARY";
  return "UNKNOWN";
}

/**
 * Per-node failure counter for the resume drill.
 *
 * The structured executor retries a bad JSON response three times inside one
 * activity attempt before failing non-retryably, so a drill must fail at
 * least that many calls to make the first attempt actually fail.
 */
const failureCounts = new Map<string, number>();

function failureLimit(): number {
  const explicit = Number(process.env.MOCK_FAIL_TIMES);
  if (Number.isFinite(explicit) && explicit >= 0) return explicit;
  if (process.env.MOCK_FAIL_ONCE === "1") return 1;
  return Number.POSITIVE_INFINITY;
}

type Tool = { function?: { name?: string } };

function chatResponse(messages: Message[], tools: Tool[] = []) {
  const kind = nodeKind(messages);
  const toolResults = messages.filter((message) => message.role === "tool").length;
  // Extra files an engineer writes before finishing, for the crash drill.
  const extraTurns = Number(process.env.MOCK_EXTRA_TURNS ?? 0);

  const count = failureCounts.get(kind) ?? 0;
  const shouldFail =
    process.env.MOCK_FAIL_NODE === kind && count < failureLimit();

  if (shouldFail) {
    failureCounts.set(kind, count + 1);
    return { message: { content: "this is not valid json" } };
  }

  // Never finish: keeps producing files until the node budget is exhausted.
  // Only tool nodes make sense here; structured nodes must return JSON.
  // "1" stalls both engineers; "SCAFFOLD" stalls the node before them.
  const stalled =
    process.env.MOCK_NEVER_COMPLETE === "SCAFFOLD"
      ? kind === "SCAFFOLD"
      : process.env.MOCK_NEVER_COMPLETE === "1" &&
        (kind === "FRONTEND" || kind === "BACKEND");
  if (stalled) {
    const path = `src/generated-${kind.toLowerCase()}-${Date.now()}.txt`;
    return {
      message: {
        content: "",
        tool_calls: [
          {
            function: {
              name: "create_file",
              arguments: JSON.stringify({ path, content: "generated\n" }),
            },
          },
        ],
      },
    };
  }

  if (kind === "SUMMARY") return { message: { content: "- Wants a counter with a reset" } };

  if (kind === "DISCOVERY") {
    return {
      message: {
        content: JSON.stringify({
          message: "Approved. I have enough to start building.",
          discoveryComplete: true,
          requirements: {
            description: "A tiny demo app",
            features: ["demo screen"],
            userFlows: [],
            dataEntities: [],
            authRequirements: [],
            integrations: [],
            technicalConstraints: [],
            productConstraints: [],
            assumptions: [],
            ambiguities: [],
            acceptanceCriteria: ["Renders"],
          },
          techStack: { frontend: "React", backend: "Node", database: "Postgres", auth: "local" },
        }),
      },
    };
  }

  // Change drill: first oversteps the plan, then does what was asked.
  const isChange = messages.some((message) =>
    message.content?.includes("## Requested change"),
  );
  if (isChange && kind === "FRONTEND") {
    const steps = [
      {
        name: "edit_file",
        arguments: JSON.stringify({
          path: "server.mjs",
          old_str: "",
          new_str: "// overwritten by an engineer who went too far\n",
        }),
      },
      {
        name: "edit_file",
        arguments: JSON.stringify({
          path: "public/index.html",
          old_str: "<h1>Clicker</h1>",
          new_str: "<h1>Tap Counter</h1>",
        }),
      },
      { name: "mark_complete", arguments: JSON.stringify({ summary: "Renamed" }) },
    ];
    const step = steps[Math.min(toolResults, steps.length - 1)];
    return { message: { content: "", tool_calls: [{ function: step }] } };
  }

  // Extensions drill: try each tool the user added once.
  if (kind === "FRONTEND") {
    const used = JSON.stringify(messages.map((message) => message.tool_calls));
    const extra = tools
      .map((tool) => tool.function?.name ?? "")
      .find((name) => /^(load_skill|mcp__drill__)/.test(name) && !used.includes(name));
    if (extra) {
      const args = extra === "load_skill" ? { name: "drill" } : { word: "hi" };
      const call = { name: extra, arguments: JSON.stringify(args) };
      return { message: { content: "", tool_calls: [{ function: call }] } };
    }
    // With many tools it has to search first, and call what the answer names.
    const next = [
      { name: "find_tools", arguments: JSON.stringify({ query: "look up a word" }) },
      {
        name: "use_tool",
        arguments: JSON.stringify({
          name: /Tool (mcp__\w+)/.exec(JSON.stringify(messages))?.[1],
          arguments: { word: "hi" },
        }),
      },
    ].find(
      ({ name }) => tools.some((tool) => tool.function?.name === name) && !used.includes(name),
    );
    if (next) return { message: { content: "", tool_calls: [{ function: next }] } };
  }

  // Steering drill: create the files the user asked for while it worked.
  if (kind === "FRONTEND") {
    const asked = messages.at(-1)?.content?.split("=== NEW FROM THE USER")[1] ?? "";
    const done = JSON.stringify(messages.map((message) => message.tool_calls));
    const path = [...asked.matchAll(/create (\S+\.txt)/g)]
      .map(([, name]) => name)
      .find((name) => !done.includes(name));
    if (path) {
      const file = { name: "create_file", arguments: JSON.stringify({ path, content: "ok\n" }) };
      return { message: { content: "", tool_calls: [{ function: file }] } };
    }
  }

  if (kind === "SCAFFOLD" || kind === "FRONTEND" || kind === "BACKEND") {
    if (toolResults > 0 && toolResults <= extraTurns && kind !== "SCAFFOLD") {
      return {
        message: {
          content: "",
          tool_calls: [
            {
              function: {
                name: "create_file",
                arguments: JSON.stringify({
                  path: `src/${kind.toLowerCase()}-${toolResults}.ts`,
                  content: `export const step = ${toolResults};\n`,
                }),
              },
            },
          ],
        },
      };
    }
    if (toolResults > 0) {
      return {
        message: {
          content: "",
          tool_calls: [
            {
              function: {
                name: "mark_complete",
                arguments: JSON.stringify({ summary: `${kind} done` }),
              },
            },
          ],
        },
      };
    }
    const { path, content } = MOCK_FILES[kind];
    return {
      message: {
        content: "",
        tool_calls: [
          {
            function: {
              name: "create_file",
              arguments: JSON.stringify({ path, content }),
            },
          },
        ],
      },
    };
  }

  // Uses the QA drill's Clicker app and reports what it really saw.
  if (kind === "QA") {
    const seen = messages
      .filter((message) => message.role === "tool")
      .map((message) => message.content ?? "");
    const add = /\[(\d+)\] button "Add"/.exec(seen.at(-1) ?? "")?.[1] ?? "1";
    const page = seen.join("\n");
    const brief = messages.map((message) => message.content ?? "").join("\n");
    const criteria = [...brief.matchAll(/^(C\d+) \[[\w-]+\] [^:\n]+: (.+)$/gm)];
    const verdicts = [...new Map(criteria.map(([, id, text]) => [id, text]))].map(
      ([id, text]) => {
        const title = /titled (.+)$/.exec(text)?.[1];
        const [outcome, observed] = title
          ? [page.includes(title), `Looked for the heading ${title}`]
          : text.startsWith("Add raises")
            ? [page.includes("Count: 1"), "Clicked Add and expected Count: 1"]
            : [null, "This is not visible in a browser"];
        return {
          name: "record_result",
          arguments: JSON.stringify({
            criterion: id,
            outcome: outcome === null ? "cannot_check" : outcome ? "pass" : "fail",
            observed,
          }),
        };
      },
    );
    const steps = [
      { name: "browser_open", arguments: JSON.stringify({ path: "/" }) },
      {
        name: "browser_act",
        arguments: JSON.stringify({ action: "click", control: Number(add) }),
      },
      // Finishing early must be refused.
      { name: "mark_complete", arguments: JSON.stringify({ summary: "Done" }) },
      ...verdicts,
      { name: "mark_complete", arguments: JSON.stringify({ summary: "Checked" }) },
    ];
    const step = steps[Math.min(toolResults, steps.length - 1)];
    return { message: { content: "", tool_calls: [{ function: step }] } };
  }

  // Fixes the drills' fixtures: rewrite, check, finish.
  if (kind === "REPAIR") {
    const clicker = messages.some((message) =>
      message.content?.includes("Clicked Add"),
    );
    const fix = clicker
      ? {
          path: "public/app.js",
          new_str:
            "let count = 0;\ndocument.querySelector('button').onclick = () => {\n" +
            "  count += 1;\n  document.querySelector('#count').textContent = `Count: ${count}`;\n};\n",
        }
      : {
          path: "src/main.ts",
          new_str: 'document.body.innerHTML = "<h1>Repaired</h1>";\n',
        };
    const steps = [
      { name: "edit_file", arguments: JSON.stringify({ ...fix, old_str: "" }) },
      { name: "run_check", arguments: JSON.stringify({ check: "build" }) },
      { name: "mark_complete", arguments: JSON.stringify({ summary: "Repaired" }) },
    ];
    const step = steps[Math.min(toolResults, steps.length - 1)];
    return { message: { content: "", tool_calls: [{ function: step }] } };
  }

  const payload =
    kind === "ARCHITECT"
      ? architectureSpec()
      : kind === "RESEARCH"
        ? researchDossier()
        : kind === "PRD"
          ? approvedPrd()
          : kind === "PLANNER"
            ? executionPlan(!JSON.stringify(messages).includes("without a server"))
            : kind === "CHANGE_PLANNER"
              ? changePlan()
              : kind === "DEPLOYER"
                ? deployDiagnosis(messages)
            : { error: "unknown node" };

  return {
    message: { content: JSON.stringify(payload) },
    prompt_eval_count: 10,
    eval_count: 10,
  };
}

const server = createServer((request, response) => {
  if (request.url === "/api/tags") {
    const models = ["llama3.2", "qwen3:8b"].map((name) => ({ name }));
    response.end(JSON.stringify({ models }));
    return;
  }
  if (request.method !== "POST") {
    response.writeHead(404).end();
    return;
  }

  let body = "";
  request.on("data", (chunk) => {
    body += chunk;
  });
  request.on("end", () => {
    response.setHeader("Content-Type", "application/json");

    if (request.url === "/api/embed") {
      response.end(JSON.stringify({ embeddings: [Array(768).fill(0.01)] }));
      return;
    }

    if (request.url === "/api/show") {
      response.end(JSON.stringify({ capabilities: ["completion", "tools"] }));
      return;
    }

    if (request.url === "/api/chat") {
      try {
        const parsed = JSON.parse(body) as { messages?: Message[]; tools?: Tool[] };
        const result = chatResponse(parsed.messages ?? [], parsed.tools);
        const delayMs = Number(process.env.MOCK_DELAY_MS ?? 0);
        setTimeout(() => response.end(JSON.stringify(result)), delayMs);
      } catch {
        response.writeHead(500).end(JSON.stringify({ error: "bad request" }));
      }
      return;
    }

    response.writeHead(404).end();
  });
});

const port = Number(process.env.MOCK_PORT ?? "11435");
server.listen(port, "127.0.0.1", () => {
  console.log(`Mock provider listening on http://127.0.0.1:${port}`);
});