-- Indexes only, for reads that scanned every project's rows. Nothing else changes.

-- CreateIndex
CREATE INDEX "Workflow_projectId_type_createdAt_idx" ON "Workflow"("projectId", "type", "createdAt");

-- CreateIndex
CREATE INDEX "Execution_workflowId_createdAt_idx" ON "Execution"("workflowId", "createdAt");

-- CreateIndex
CREATE INDEX "RuntimeEvent_executionId_type_idx" ON "RuntimeEvent"("executionId", "type");

-- CreateIndex
CREATE INDEX "RuntimeEvent_nodeId_type_idx" ON "RuntimeEvent"("nodeId", "type");

-- CreateIndex
CREATE INDEX "ToolCall_nodeId_createdAt_idx" ON "ToolCall"("nodeId", "createdAt");
