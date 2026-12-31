import { createHash } from "node:crypto";
import {
  ArtifactType,
  CriterionStatus,
  WorkflowStatus,
  type AcceptanceCriterion,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import {
  ApprovedPRDSchema,
  ChangePlanSchema,
} from "@/src/cognition/types/artifact-validators";

export const CRITERION_OUTCOMES = ["pass", "fail", "cannot_check"] as const;
export type CriterionOutcome = (typeof CRITERION_OUTCOMES)[number];

const MAX_OBSERVED_CHARS = 1_000;

function criterionKey(feature: string, criterion: string): string {
  return createHash("sha256")
    .update(`${normalize(feature)}\n${normalize(criterion)}`)
    .digest("hex")
    .slice(0, 32);
}

/** The name agents and reports use for a criterion. */
export function criterionLabel(criterion: { position: number }): string {
  return `C${criterion.position}`;
}

export async function listCriteria(
  projectId: string,
): Promise<AcceptanceCriterion[]> {
  return prisma.acceptanceCriterion.findMany({
    where: { projectId },
    orderBy: { position: "asc" },
  });
}

export interface CriterionText {
  feature: string;
  criterion: string;
  priority: string;
}

type CriterionSource = {
  feature: string;
  acceptanceCriteria: string[];
  priority: string;
}[];

function normalize(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

/** The PRD's criteria with every finished change applied, oldest first. */
export function mergeCriteria(
  approved: CriterionSource,
  changes: { add: CriterionSource; remove: string[] }[],
): CriterionText[] {
  const flatten = (source: CriterionSource): CriterionText[] =>
    source.flatMap(({ feature, acceptanceCriteria, priority }) =>
      acceptanceCriteria
        .filter((criterion) => criterion.trim())
        .map((criterion) => ({ feature, criterion, priority })),
    );
  let current = flatten(approved);
  for (const change of changes) {
    const removed = new Set(change.remove.map(normalize));
    current = [
      ...current.filter((item) => !removed.has(normalize(item.criterion))),
      ...flatten(change.add),
    ];
  }
  const unique = new Map(
    current.map((item) => [criterionKey(item.feature, item.criterion), item]),
  );
  return [...unique.values()];
}

/** What the app must do now: the approved PRD plus finished changes. */
export async function currentCriteria(
  projectId: string,
): Promise<CriterionText[]> {
  const artifact = await prisma.artifact.findFirst({
    where: { projectId, type: ArtifactType.APPROVED_PRD },
    orderBy: { version: "desc" },
    select: { content: true, createdAt: true },
  });
  const prd = ApprovedPRDSchema.safeParse(artifact?.content);
  if (!artifact || !prd.success) return [];

  const plans = await prisma.artifact.findMany({
    where: {
      projectId,
      type: ArtifactType.CHANGE_PLAN,
      createdAt: { gt: artifact.createdAt },
      workflow: { status: WorkflowStatus.COMPLETED },
    },
    orderBy: { version: "asc" },
    select: { content: true },
  });
  return mergeCriteria(
    prd.data.validatedRequirements,
    plans.flatMap(({ content }) => {
      const plan = ChangePlanSchema.safeParse(content);
      return plan.success ? [plan.data.criteria] : [];
    }),
  );
}

/**
 * Makes the stored list match the current criteria and puts every one back to
 * FAILING. A pass only ever describes the exact snapshot it was seen on.
 */
export async function resetCriteria(
  projectId: string,
): Promise<AcceptanceCriterion[]> {
  const wanted = new Map(
    (await currentCriteria(projectId)).map((item) => [
      criterionKey(item.feature, item.criterion),
      item,
    ]),
  );
  if (wanted.size === 0) return [];

  await prisma.$transaction(async (tx) => {
    await tx.acceptanceCriterion.deleteMany({
      where: { projectId, key: { notIn: [...wanted.keys()] } },
    });
    let position = 0;
    for (const [key, value] of wanted) {
      position += 1;
      const fresh = {
        ...value,
        position,
        status: CriterionStatus.FAILING,
        outcome: null,
        observed: null,
        reportId: null,
        snapshotHash: null,
        checkedAt: null,
      };
      await tx.acceptanceCriterion.upsert({
        where: { projectId_key: { projectId, key } },
        create: { projectId, key, ...fresh },
        update: fresh,
      });
    }
  });
  return listCriteria(projectId);
}

/** Only `src/runtime/qa` calls this, from the QA agent's own tool. */
export async function recordCriterion(input: {
  projectId: string;
  label: string;
  outcome: CriterionOutcome;
  observed: string;
  reportId: string;
  snapshotHash: string;
}): Promise<AcceptanceCriterion | null> {
  const position = Number(/^C(\d+)$/i.exec(input.label.trim())?.[1]);
  if (!Number.isInteger(position)) return null;
  const criterion = await prisma.acceptanceCriterion.findFirst({
    where: { projectId: input.projectId, position },
  });
  if (!criterion) return null;
  return prisma.acceptanceCriterion.update({
    where: { id: criterion.id },
    data: {
      status:
        input.outcome === "pass"
          ? CriterionStatus.PASSING
          : CriterionStatus.FAILING,
      outcome: input.outcome,
      observed: input.observed.slice(0, MAX_OBSERVED_CHARS),
      reportId: input.reportId,
      snapshotHash: input.snapshotHash,
      checkedAt: new Date(),
    },
  });
}

export type AcceptanceVerdict = {
  status: "passed" | "failed" | "blocked";
  output: string;
};

type JudgedCriterion = Pick<
  AcceptanceCriterion,
  "position" | "feature" | "criterion" | "priority" | "outcome" | "observed"
>;

/**
 * Only must-have criteria decide. A must-have QA never got to, or none that
 * could be confirmed at all, is unknown rather than passed.
 */
export function judgeCriteria(criteria: JudgedCriterion[]): AcceptanceVerdict {
  const line = (item: JudgedCriterion): string =>
    `${criterionLabel(item)} ${item.outcome ?? "not checked"} [${item.priority}] ` +
    `${item.feature}: ${item.criterion}` +
    (item.observed ? `\n   Observed: ${item.observed}` : "");

  const passed = criteria.filter((item) => item.outcome === "pass");
  const required = criteria.filter((item) => item.priority === "must-have");
  const failed = required.filter((item) => item.outcome === "fail");
  const unknown = required.filter((item) => item.outcome === null);
  const rest = criteria.filter(
    (item) => item.outcome !== "pass" && !failed.includes(item),
  );
  const output = [
    `${passed.length} of ${criteria.length} criteria confirmed in the browser`,
    ...failed.map(line),
    ...rest.map(line),
  ].join("\n");

  if (failed.length > 0) return { status: "failed", output };
  if (unknown.length > 0 || passed.length === 0) {
    return { status: "blocked", output };
  }
  return { status: "passed", output };
}
