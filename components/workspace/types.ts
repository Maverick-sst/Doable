import type { TimelineItem } from "@/src/runtime/timeline/build";

export type { TimelineItem };

export interface VerificationStep {
  name: string;
  status: string;
  durationMs: number;
  output: string;
}

export interface Verification {
  id: string;
  status: string;
  output: string | null;
  snapshotHash: string | null;
  previewUrl: string | null;
  steps: VerificationStep[] | null;
  evidence: unknown;
  attempt: number;
  createdAt: string;
  updatedAt: string;
}

export interface Criterion {
  id: string;
  criterion: string;
  feature: string;
  priority: string;
  status: "FAILING" | "PASSING";
  outcome: "pass" | "fail" | "cannot_check" | null;
  observed: string | null;
}

export interface ProjectStatus {
  status: string;
  built: boolean;
  failureReason: string | null;
  build: {
    status: string;
    workflowId: string;
    execution: {
      id: string;
      status: string;
      failureReason: string | null;
      temporalWorkflowId: string | null;
    } | null;
  } | null;
}

/** What each agent is called, and what it is doing while it works. */
export const AGENTS: Record<string, { name: string; doing: string }> = {
  ARCHITECT: { name: "Architect", doing: "Designing the architecture" },
  RESEARCH: { name: "Researcher", doing: "Looking into the details" },
  PRD_REVIEWER: { name: "Product reviewer", doing: "Writing what must work" },
  PLANNER: { name: "Planner", doing: "Splitting the work into tasks" },
  CHANGE_PLANNER: { name: "Change planner", doing: "Planning the change" },
  SCAFFOLD: { name: "Scaffolder", doing: "Setting up the project" },
  FRONTEND_ENG: { name: "Frontend engineer", doing: "Building the interface" },
  BACKEND_ENG: { name: "Backend engineer", doing: "Building the backend" },
  QA: { name: "QA", doing: "Using the app to check it" },
  REPAIR: { name: "Repair engineer", doing: "Fixing what the check found" },
  DEPLOYER: { name: "Deployer", doing: "Looking into the deployment" },
};

export function agentName(type: string): string {
  return AGENTS[type]?.name ?? type.replaceAll("_", " ").toLowerCase();
}
