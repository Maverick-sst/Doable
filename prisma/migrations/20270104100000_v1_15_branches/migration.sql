-- The project this one was copied from, to compare the two.
ALTER TABLE "Project" ADD COLUMN "branchedFromId" TEXT;
CREATE INDEX "Project_branchedFromId_idx" ON "Project"("branchedFromId");
ALTER TABLE "Project" ADD CONSTRAINT "Project_branchedFromId_fkey"
  FOREIGN KEY ("branchedFromId") REFERENCES "Project"("id") ON DELETE SET NULL ON UPDATE CASCADE;
