import { createHash } from "node:crypto";
import {
  ArtifactType,
  CriterionStatus,
  type AcceptanceCriterion,
} from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApprovedPRDSchema } from "@/src/cognition/types/artifact-validators";

export const CRITERION_OUTCOMES = ["pass", "fail", "cannot_check"] as const;
export type CriterionOutcome = (typeof CRITERION_OUTCOMES)[number];

const MAX_OBSERVED_CHARS = 1_000;

function criterionKey(feature: string, criterion: string): string {
  const normal = (text: string) => text.trim().toLowerCase().replace(/\s+/g, " ");
  return createHash("sha256")
    .update(`${normal(feature)}\n${normal(criterion)}`)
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

/**
 * Makes the stored list match the approved PRD and puts every criterion back
 * to FAILING. A pass only ever describes the exact snapshot it was seen on.
 */
export async function resetCriteria(
  projectId: string,
): Promise<AcceptanceCriterion[]> {
  const artifact = await prisma.artifact.findFirst({
    where: { projectId, type: ArtifactType.APPROVED_PRD },
    orderBy: { version: "desc" },
    select: { content: true },
  });
  const prd = ApprovedPRDSchema.safeParse(artifact?.content);
  if (!prd.success) return [];

  const wanted = new Map<
    string,
    { feature: string; criterion: string; priority: string }
  >();
  for (const { feature, acceptanceCriteria, priority } of prd.data
    .validatedRequirements) {
    for (const criterion of acceptanceCriteria) {
      if (!criterion.trim()) continue;
      const key = criterionKey(feature, criterion);
      if (!wanted.has(key)) wanted.set(key, { feature, criterion, priority });
    }
  }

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
