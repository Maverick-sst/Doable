-- v1.3 P3: acceptance criteria that only QA can mark as passing.
-- Additive only.
CREATE TYPE "CriterionStatus" AS ENUM ('FAILING', 'PASSING');

CREATE TABLE "AcceptanceCriterion" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "position" INTEGER NOT NULL,
    "feature" TEXT NOT NULL,
    "criterion" TEXT NOT NULL,
    "priority" TEXT NOT NULL,
    "status" "CriterionStatus" NOT NULL DEFAULT 'FAILING',
    "outcome" TEXT,
    "observed" TEXT,
    "reportId" TEXT,
    "snapshotHash" TEXT,
    "checkedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AcceptanceCriterion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AcceptanceCriterion_projectId_key_key"
  ON "AcceptanceCriterion"("projectId", "key");

ALTER TABLE "AcceptanceCriterion" ADD CONSTRAINT "AcceptanceCriterion_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
