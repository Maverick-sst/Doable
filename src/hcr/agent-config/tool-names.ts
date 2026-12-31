/**
 * Name-only view of the model-facing tool catalog. Configuration never
 * imports tool definitions, so eligibility can be validated without loading
 * or exposing executable contracts. `tests/hcr-agent-config.test.ts` asserts
 * this list stays in sync with `lib/tools.ts`.
 */
export const KNOWN_TOOL_NAMES = [
  "create_file",
  "edit_file",
  "read_file",
  "search_files",
  "delete_file",
  "run_check",
  "browser_open",
  "browser_act",
  "record_result",
  "mark_complete",
] as const;

export type KnownToolName = (typeof KNOWN_TOOL_NAMES)[number];

/** Agents that change the project. They can never record a QA result. */
export const FILE_TOOL_NAMES: readonly KnownToolName[] = [
  "create_file",
  "edit_file",
  "read_file",
  "search_files",
  "delete_file",
  "run_check",
  "mark_complete",
];

/** QA drives the running app. It can never read or change the source. */
export const QA_TOOL_NAMES: readonly KnownToolName[] = [
  "browser_open",
  "browser_act",
  "record_result",
  "mark_complete",
];
