import { ArtifactType, NodeType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizePath } from "@/src/cognition/plan-validation";
import { ExecutionPlanSchema } from "@/src/cognition/types/artifact-validators";

/**
 * What the setup step may write in a first build.
 *
 * It runs alone, so each feature it writes is time the engineers could have
 * worked in, on a file the plan gave to one of them. It owns the root of the
 * project and the shared tasks. Anything else it may only stub, so that the
 * project builds.
 */

const STUB_MAX_LINES = 30;
const TEST_FILE = /(^|\/)(tests?|__tests__|e2e)\/|\.(test|spec)\.[cm]?[jt]sx?$/;

interface SharedTasks {
  sharedTasks: { filesToCreate: string[]; filesToModify: string[] }[];
}

/** Why setup may not write this content to this path, or null when it may. */
export function setupScopeIssue(
  plan: SharedTasks,
  path: string,
  content: string,
): string | null {
  const target = normalizePath(path);
  const shared = plan.sharedTasks.flatMap((task) => [
    ...task.filesToCreate,
    ...task.filesToModify,
  ]);
  if (!target.includes("/") || shared.map(normalizePath).includes(target)) return null;
  if (TEST_FILE.test(target)) {
    return `Error: ${path} is a test. The engineer who builds the feature writes it.`;
  }
  const lines = content.trimEnd().split("\n").length;
  if (lines <= STUB_MAX_LINES) return null;
  return (
    `Error: ${path} is not in a shared task, so an engineer builds it after you. ` +
    `If the project cannot build without it, write a stub of at most ` +
    `${STUB_MAX_LINES} lines (this has ${lines}). Otherwise leave it out.`
  );
}

/** Null for every other agent, and in a change, where the change plan decides. */
export async function setupScopeViolation(
  nodeId: string,
  path: string,
  content: string,
): Promise<string | null> {
  const node = await prisma.node.findUnique({
    where: { id: nodeId },
    select: { type: true, execution: { select: { workflowId: true } } },
  });
  if (node?.type !== NodeType.SCAFFOLD) return null;
  const artifact = await prisma.artifact.findFirst({
    where: { workflowId: node.execution.workflowId, type: ArtifactType.EXECUTION_PLAN },
    orderBy: { version: "desc" },
    select: { content: true },
  });
  const plan = ExecutionPlanSchema.safeParse(artifact?.content);
  return plan.success ? setupScopeIssue(plan.data, path, content) : null;
}

/** Said with a passing build, because more checks find nothing new to set up. */
export async function setupDoneNote(nodeId: string): Promise<string> {
  const setups = await prisma.node.count({ where: { id: nodeId, type: NodeType.SCAFFOLD } });
  return setups === 0
    ? ""
    : "\n\nThe project installs and builds. If every shared task is done, call " +
        "mark_complete now. The engineers take it from here.";
}
