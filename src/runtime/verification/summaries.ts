import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Check reports without their weight. Step output and evidence can be hundreds
 * of kilobytes each, and these are read again on every change, so Postgres
 * takes out the few fields that are shown.
 */
const STEPS = Prisma.sql`(
  SELECT jsonb_agg(jsonb_build_object(
    'name', step->'name', 'status', step->'status', 'durationMs', step->'durationMs'
  ) ORDER BY position)
  FROM jsonb_array_elements(
    CASE jsonb_typeof(report.steps) WHEN 'array' THEN report.steps ELSE '[]'::jsonb END
  ) WITH ORDINALITY AS list(step, position)
)`;
const SCREENSHOT = Prisma.sql`NULLIF(report.evidence #>> '{browser,screenshotUrl}', '')`;

export interface StepSummary {
  name: string;
  status: string;
  durationMs: number;
}

export interface ReportSummary {
  id: string;
  status: string;
  attempt: number;
  steps: StepSummary[] | null;
  screenshotUrl: string | null;
  createdAt: Date;
}

/** Newest first. */
export async function listReportSummaries(
  projectId: string,
  limit: number,
): Promise<ReportSummary[]> {
  return prisma.$queryRaw<ReportSummary[]>`
    SELECT report.id, report.status::text AS status, report.attempt, report."createdAt",
      ${STEPS} AS steps, ${SCREENSHOT} AS "screenshotUrl"
    FROM (
      SELECT * FROM "VerificationReport" WHERE "projectId" = ${projectId}
      ORDER BY "createdAt" DESC LIMIT ${limit}
    ) report
    ORDER BY report."createdAt" DESC`;
}

export interface LatestVerification extends ReportSummary {
  output: string | null;
  durationMs: number | null;
  snapshotHash: string | null;
  previewUrl: string | null;
  updatedAt: Date;
}

export async function latestVerification(
  projectId: string,
): Promise<LatestVerification | null> {
  const [latest] = await prisma.$queryRaw<LatestVerification[]>`
    SELECT report.id, report.status::text AS status, report.attempt, report.output,
      report."durationMs", report."snapshotHash", report."previewUrl", report."createdAt",
      report."updatedAt", ${STEPS} AS steps, ${SCREENSHOT} AS "screenshotUrl"
    FROM (
      SELECT * FROM "VerificationReport" WHERE "projectId" = ${projectId}
      ORDER BY "createdAt" DESC LIMIT 1
    ) report`;
  return latest ?? null;
}

/** The screenshot of each project's latest passed check. */
export async function latestScreenshots(
  projectIds: string[],
): Promise<Map<string, string | null>> {
  if (projectIds.length === 0) return new Map();
  const rows = await prisma.$queryRaw<{ projectId: string; screenshotUrl: string | null }[]>`
    SELECT project.id AS "projectId", ${SCREENSHOT} AS "screenshotUrl"
    FROM unnest(${projectIds}::text[]) AS project(id)
    CROSS JOIN LATERAL (
      SELECT evidence FROM "VerificationReport"
      WHERE "projectId" = project.id AND status = 'PASSED'
      ORDER BY "createdAt" DESC LIMIT 1
    ) report`;
  return new Map(rows.map((row) => [row.projectId, row.screenshotUrl]));
}
