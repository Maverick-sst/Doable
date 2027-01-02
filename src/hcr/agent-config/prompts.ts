import {
  CHANGE_PLANNER_SYSTEM_PROMPT,
  ARCHITECT_SYSTEM_PROMPT,
  BACKEND_ENGINEER_SYSTEM_PROMPT,
  FRONTEND_ENGINEER_SYSTEM_PROMPT,
  PRD_REVIEWER_SYSTEM_PROMPT,
  DEPLOYER_SYSTEM_PROMPT,
  QA_SYSTEM_PROMPT,
  REPAIR_ENGINEER_SYSTEM_PROMPT,
  RESEARCHER_SYSTEM_PROMPT,
  SCAFFOLD_ENGINEER_SYSTEM_PROMPT,
  STAFF_ENGINEER_SYSTEM_PROMPT,
} from "@/src/cognition/prompts";
import { sha256 } from "./hash";
import type { AgentType } from "./types";

/**
 * Prompt identity is explicit so a run can be reproduced from the version and
 * hash recorded on its node. Bump `version` whenever prompt wording changes;
 * the hash is derived from the content, so an unversioned edit is still
 * detectable.
 */
export interface VersionedPrompt {
  id: string;
  version: string;
  hash: string;
  content: string;
}

export const PROMPT_CATALOG_VERSION = "1.0.0";

function versionedPrompt(
  id: string,
  content: string,
  version: string = PROMPT_CATALOG_VERSION,
): VersionedPrompt {
  return { id, version, hash: sha256(content), content };
}

export const AGENT_PROMPTS: Record<AgentType, VersionedPrompt> = {
  ARCHITECT: versionedPrompt("architect-system", ARCHITECT_SYSTEM_PROMPT),
  RESEARCHER: versionedPrompt("researcher-system", RESEARCHER_SYSTEM_PROMPT),
  PRD_REVIEWER: versionedPrompt("prd-reviewer-system", PRD_REVIEWER_SYSTEM_PROMPT),
  STAFF_ENGINEER: versionedPrompt(
    "staff-engineer-system",
    STAFF_ENGINEER_SYSTEM_PROMPT,
    "1.2.0",
  ),
  CHANGE_PLANNER: versionedPrompt(
    "change-planner-system",
    CHANGE_PLANNER_SYSTEM_PROMPT,
  ),
  SCAFFOLD_ENG: versionedPrompt(
    "scaffold-engineer-system",
    SCAFFOLD_ENGINEER_SYSTEM_PROMPT,
    "1.2.0",
  ),
  FRONTEND_ENG: versionedPrompt(
    "frontend-engineer-system",
    FRONTEND_ENGINEER_SYSTEM_PROMPT,
    "1.3.0",
  ),
  BACKEND_ENG: versionedPrompt(
    "backend-engineer-system",
    BACKEND_ENGINEER_SYSTEM_PROMPT,
    "1.3.0",
  ),
  REPAIR_ENG: versionedPrompt(
    "repair-engineer-system",
    REPAIR_ENGINEER_SYSTEM_PROMPT,
    "1.1.0",
  ),
  QA_ENG: versionedPrompt("qa-engineer-system", QA_SYSTEM_PROMPT),
  DEPLOYER: versionedPrompt("deployer-system", DEPLOYER_SYSTEM_PROMPT),
};
