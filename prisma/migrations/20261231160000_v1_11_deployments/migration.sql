-- v1.3 P6: deployments. Additive only.
ALTER TYPE "NodeType" ADD VALUE 'DEPLOYER';
ALTER TYPE "ArtifactType" ADD VALUE 'DEPLOY_DIAGNOSIS';
ALTER TYPE "WorkflowType" ADD VALUE 'DEPLOYMENT';

CREATE TYPE "DeploymentStatus" AS ENUM ('RUNNING', 'LIVE', 'SUPERSEDED', 'FAILED', 'STOPPED');

CREATE TABLE "Deployment" (
    "id" TEXT NOT NULL,
    "projectId" TEXT NOT NULL,
    "releaseId" TEXT NOT NULL,
    "activeKey" TEXT,
    "status" "DeploymentStatus" NOT NULL DEFAULT 'RUNNING',
    "target" TEXT NOT NULL,
    "snapshotHash" TEXT NOT NULL,
    "config" JSONB NOT NULL,
    "stages" JSONB NOT NULL,
    "url" TEXT,
    "faultOwner" TEXT,
    "failureReason" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" TIMESTAMP(3),

    CONSTRAINT "Deployment_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Deployment_activeKey_key" ON "Deployment"("activeKey");
CREATE INDEX "Deployment_projectId_createdAt_idx" ON "Deployment"("projectId", "createdAt");

ALTER TABLE "Deployment" ADD CONSTRAINT "Deployment_projectId_fkey"
  FOREIGN KEY ("projectId") REFERENCES "Project"("id") ON DELETE CASCADE ON UPDATE CASCADE;
