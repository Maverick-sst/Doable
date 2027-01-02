/**
 * Timeouts used inside the Temporal workflow sandbox.
 *
 * Workflow code runs in a deterministic VM where `process` is not defined, so
 * this module must not read environment variables. Keep these values as
 * literals. Operator-tunable budgets that need `process.env` live in
 * `src/runtime/budgets.ts` and are consumed by activities and the runtime
 * boundary, outside the sandbox.
 */

/** Short read-only DB checks. */
export const DATABASE_ACTIVITY_TIMEOUT = "30 seconds" as const;

/** Structured nodes: one model call that may think for a long time. */
export const STRUCTURED_NODE_ACTIVITY_TIMEOUT = "30 minutes" as const;

/** Tool nodes: up to 120 model turns plus file I/O. */
export const TOOL_NODE_ACTIVITY_TIMEOUT = "60 minutes" as const;

/** Heartbeat lease; the heartbeat fires every 30 seconds. */
export const HEARTBEAT_TIMEOUT = "2 minutes" as const;

/** Bound on one activity attempt including scheduled retries. */
export const NODE_SCHEDULE_TO_CLOSE_TIMEOUT = "2 hours" as const;

/** Retry count for node activities. */
export const NODE_ACTIVITY_ATTEMPTS = 3 as const;

/** Waits 4 s and 8 s, so that a restarting database does not fail the build. */
export const NODE_RETRY_INTERVAL = "4 seconds" as const;

/** Steps that only use the database: about half a minute of waiting in all. */
export const DATABASE_ACTIVITY_ATTEMPTS = 6 as const;

/** Recording a failure: without it the project would say "building" forever. */
export const FAILURE_RECORD_TIMEOUT = "1 day" as const;
export const FAILURE_RECORD_MAX_INTERVAL = "30 seconds" as const;
/** Memory curation: DB passes plus bounded embedding calls. */
export const MEMORY_ACTIVITY_TIMEOUT = "10 minutes" as const;

/** Sandbox verification: install, build, test, preview, browser, then QA. */
export const VERIFICATION_ACTIVITY_TIMEOUT = "70 minutes" as const;

/** One repair pass: a bounded tool node plus re-verification scheduling. */
export const REPAIR_ACTIVITY_TIMEOUT = "60 minutes" as const;

/** Total verification plus at most one repair and re-verification. */
export const VERIFICATION_WORKFLOW_TIMEOUT = "6 hours" as const;

/** One deployment stage; the longest is install plus build. */
export const DEPLOY_STAGE_ACTIVITY_TIMEOUT = "25 minutes" as const;

/** Stopping a failed release and restoring the live one. */
export const DEPLOY_FAIL_ACTIVITY_TIMEOUT = "3 minutes" as const;

/** Shorter than the age at which a deployment counts as abandoned. */
export const DEPLOY_WORKFLOW_TIMEOUT = "2 hours" as const;

export const REPAIR_MAX_ATTEMPTS = 2 as const;
