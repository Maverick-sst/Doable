/**
 * Phased eval: builds one app, then changes it several times, checking and
 * scoring it after every phase. Uses the configured model, so it costs money.
 *
 *   bun run temporal:worker
 *   bun scripts/eval.ts evals/notes.json [phases]
 *
 * Results go to DOABLE_HOME/evals after every phase. The project is kept, so
 * every step can be inspected in the app.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ArtifactType,
  NodeType,
  ProjectStatus,
  VerificationStatus,
  WorkflowType,
} from "@prisma/client";
import { WorkflowNotFoundError } from "@temporalio/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { getCurrentUser } from "@/src/auth";
import { createArtifact } from "@/src/runtime/artifacts/create-artifact";
import { listCriteria } from "@/src/runtime/acceptance";
import { getTemporalClient } from "@/src/temporal/client";
import { buildVerificationWorkflowId } from "@/src/temporal/contracts/verification";
import { startBuild } from "@/src/temporal/runtime";
import { scorePhase, type PhaseScore } from "./eval/score";

const POLL_MS = 3_000;
const BUILD_LIMIT_MS = 90 * 60 * 1000;
const CHECK_START_LIMIT_MS = 2 * 60 * 1000;

const DatasetSchema = z.object({
  name: z.string().regex(/^[\w-]+$/),
  weights: z.object({ browser: z.number().min(0), code: z.number().min(0) }),
  requirements: z.record(z.string(), z.unknown()),
  phases: z.array(z.string().min(1)).min(1),
});
type Dataset = z.infer<typeof DatasetSchema>;

const StepsSchema = z
  .array(z.object({ name: z.string(), status: z.string() }))
  .catch([]);

interface PhaseResult {
  phase: number;
  prompt: string;
  build: string;
  failure: string | null;
  checks: { status: string; steps: { name: string; status: string }[] }[];
  criteria: { criterion: string; status: string; observed: string | null }[];
  score: PhaseScore;
  minutes: number;
  tokens: { prompt: number; cachedPrompt: number; completion: number; calls: number };
  estimatedCostUsd: number;
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function createEvalProject(dataset: Dataset, userId: string): Promise<string> {
  const project = await prisma.project.create({
    data: {
      name: `eval-${dataset.name}-${new Date().toISOString().slice(0, 16)}`,
      userId,
      status: ProjectStatus.PENDING,
    },
  });
  await prisma.projectMemory.create({
    data: {
      projectId: project.id,
      domain: "FULL_STACK_APPLICATION",
      requirements: {},
      techStack: {},
      summary: "",
    },
  });
  const workflow = await prisma.workflow.create({
    data: { projectId: project.id, type: WorkflowType.DISCOVERY, status: "COMPLETED" },
  });
  await createArtifact({
    projectId: project.id,
    workflowId: workflow.id,
    type: ArtifactType.DISCOVERY_REQUIREMENT,
    producedBy: NodeType.DISCOVERY,
    content: dataset.requirements,
  });
  return project.id;
}

async function waitForBuild(
  projectId: string,
): Promise<{ status: ProjectStatus; failureReason: string | null }> {
  const deadline = Date.now() + BUILD_LIMIT_MS;
  while (Date.now() < deadline) {
    await sleep(POLL_MS);
    const project = await prisma.project.findUniqueOrThrow({
      where: { id: projectId },
      select: { status: true, failureReason: true },
    });
    if (project.status !== ProjectStatus.IN_PROGRESS) return project;
  }
  throw new Error("The build did not finish in time");
}

/**
 * Waits for the whole verify, repair, verify loop that a build starts. The
 * report exists shortly before its workflow does, hence the retry.
 */
async function waitForChecks(projectId: string, since: Date): Promise<void> {
  const deadline = Date.now() + CHECK_START_LIMIT_MS;
  while (Date.now() < deadline) {
    const first = await prisma.verificationReport.findFirst({
      where: { projectId, createdAt: { gte: since } },
      orderBy: { createdAt: "asc" },
      select: { id: true },
    });
    if (first) {
      try {
        await getTemporalClient()
          .workflow.getHandle(buildVerificationWorkflowId(first.id))
          .result();
        return;
      } catch (error) {
        // A failed workflow has closed its report; that is a result too.
        if (!(error instanceof WorkflowNotFoundError)) return;
      }
    }
    await sleep(POLL_MS);
  }
  throw new Error("The check of this phase never started");
}

async function readUsage(
  projectId: string,
  since: Date,
): Promise<Pick<PhaseResult, "tokens" | "estimatedCostUsd">> {
  const events = await prisma.runtimeEvent.findMany({
    where: {
      type: "model.usage",
      createdAt: { gte: since },
      execution: { workflow: { projectId } },
    },
    select: { payload: true },
  });
  const sum = (key: string): number =>
    events.reduce((total, { payload }) => {
      const value = (payload as Record<string, unknown> | null)?.[key];
      return total + (typeof value === "number" ? value : 0);
    }, 0);
  return {
    tokens: {
      prompt: sum("promptTokens"),
      cachedPrompt: sum("cachedPromptTokens"),
      completion: sum("completionTokens"),
      calls: events.length,
    },
    estimatedCostUsd: sum("estimatedCostUsd"),
  };
}

async function runPhase(
  dataset: Dataset,
  projectId: string,
  userId: string,
  index: number,
): Promise<PhaseResult> {
  const since = new Date();
  const prompt = dataset.phases[index];
  await startBuild({ projectId, userId, prompt });
  const project = await waitForBuild(projectId);
  const built = project.status === ProjectStatus.IDLE;
  if (built) await waitForChecks(projectId, since);

  const reports = await prisma.verificationReport.findMany({
    where: { projectId, createdAt: { gte: since } },
    orderBy: { createdAt: "asc" },
    select: { status: true, steps: true },
  });
  const checks = reports.map((report) => ({
    status: report.status,
    steps: StepsSchema.parse(report.steps).map(({ name, status }) => ({ name, status })),
  }));
  // Results from an earlier phase must not count for a phase that was not checked.
  const criteria = checks.length > 0 ? await listCriteria(projectId) : [];
  return {
    phase: index + 1,
    prompt,
    build: project.status,
    failure: project.failureReason,
    checks,
    criteria: criteria.map(({ criterion, status, observed }) => ({
      criterion,
      status,
      observed,
    })),
    score: scorePhase({ criteria, firstCheck: checks[0] ?? null }, dataset.weights),
    minutes: Math.round((Date.now() - since.getTime()) / 6_000) / 10,
    ...(await readUsage(projectId, since)),
  };
}

async function main(): Promise<void> {
  const [file, limit] = process.argv.slice(2);
  if (!file) throw new Error("Usage: bun scripts/eval.ts <dataset.json> [phases]");
  const dataset = DatasetSchema.parse(JSON.parse(await readFile(file, "utf8")));
  const user = await getCurrentUser();
  if (!user) throw new Error("No local user");

  const projectId = await createEvalProject(dataset, user.id);
  const directory = path.join(path.resolve(process.env.DOABLE_HOME ?? ".doable"), "evals");
  await mkdir(directory, { recursive: true });
  const output = path.join(directory, `${dataset.name}-${projectId}.json`);
  console.log(`Project ${projectId}\nResults ${output}`);

  const results: PhaseResult[] = [];
  const count = Math.min(Number(limit) || dataset.phases.length, dataset.phases.length);
  for (let index = 0; index < count; index += 1) {
    const result = await runPhase(dataset, projectId, user.id, index);
    results.push(result);
    await writeFile(
      output,
      JSON.stringify(
        { dataset: dataset.name, projectId, model: process.env.MODEL ?? null, results },
        null,
        2,
      ),
    );
    const percent = (value: number): string => `${Math.round(value * 100)}%`;
    console.log(
      `Phase ${result.phase}: ${percent(result.score.total)} ` +
        `(browser ${percent(result.score.browser)}, code ${percent(result.score.code)}) ` +
        `build ${result.build}, checks ${result.checks.map((item) => item.status).join(" > ") || "none"}, ` +
        `${result.minutes} min, ${result.tokens.prompt + result.tokens.completion} tokens`,
    );
    // A later phase would only measure the damage of this one.
    if (result.build !== ProjectStatus.IDLE) break;
    if (result.checks.at(-1)?.status === VerificationStatus.BLOCKED) break;
  }
}

main()
  .then(() => process.exit(0))
  .catch((error) => {
    console.error("Eval failed:", error instanceof Error ? error.message : error);
    process.exit(1);
  });
