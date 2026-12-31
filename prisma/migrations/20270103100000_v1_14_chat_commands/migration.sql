-- The model the user picked for a project; null follows the configuration.
ALTER TABLE "Project" ADD COLUMN "model" TEXT;

-- Stands in for every earlier message of its project when agents read them.
ALTER TABLE "Message" ADD COLUMN "summary" BOOLEAN NOT NULL DEFAULT false;
