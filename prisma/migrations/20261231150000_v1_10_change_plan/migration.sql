-- v1.3 P4: changing an app that is already built. Additive only.
ALTER TYPE "NodeType" ADD VALUE 'CHANGE_PLANNER' BEFORE 'SCAFFOLD';
ALTER TYPE "ArtifactType" ADD VALUE 'CHANGE_PLAN';
