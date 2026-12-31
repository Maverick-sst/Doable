-- v1.3 P1: SCAFFOLD runs between PLANNER and the parallel engineers.
-- Additive only: existing rows and enum values are unchanged.
ALTER TYPE "NodeType" ADD VALUE IF NOT EXISTS 'SCAFFOLD' AFTER 'PLANNER';
