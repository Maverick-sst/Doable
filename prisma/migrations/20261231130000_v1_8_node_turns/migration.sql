-- v1.3 P5: progress of a tool loop, so a crashed worker continues the node.
-- Additive only.
CREATE TABLE "NodeTurn" (
    "nodeId" TEXT NOT NULL,
    "iteration" INTEGER NOT NULL,
    "entries" JSONB NOT NULL,
    "elapsedMs" INTEGER NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "NodeTurn_pkey" PRIMARY KEY ("nodeId", "iteration")
);

ALTER TABLE "NodeTurn" ADD CONSTRAINT "NodeTurn_nodeId_fkey"
  FOREIGN KEY ("nodeId") REFERENCES "Node"("id") ON DELETE CASCADE ON UPDATE CASCADE;
