import type { DoableIdentity } from "./types";
import type { ArtifactType, NodeType } from "@prisma/client";

/**
 * HCR orchestration boundary contract.
 *
 * Reuses the stable Doable identity model from `./types` so the pilot and
 * HCR paths correlate the same way. Temporal owns sequencing/retries;
 * Postgres remains the product source of truth.
 */

/** Input to the Temporal HCR workflow (first-node slice: ARCHITECT). */
export interface TemporalHcrWorkflowInput {
  identity: DoableIdentity;
  /** Original user prompt, threaded unchanged like the previous path. */
  prompt: string;
  /** Explicit input artifact; null for the first node (resolves latest DISCOVERY_REQUIREMENT). */
  inputArtifactId?: string | null;
}

/** Input to every HCR activity. Payload stays empty until Agent 03 defines it. */
export interface TemporalHcrActivityInput {
  identity: DoableIdentity;
}

/** Validated product context resolved by `validateHcrContext`. */
export interface ValidatedHcrContext {
  doableProjectId: string;
  doableWorkflowId: string;
  doableExecutionId: string;
  doableNodeId: string;
  /** Node type of the referenced row — seeds the generic execution loop. */
  nodeType: NodeType;
  /**
   * Other not-yet-started nodes at the same position, run alongside it.
   * Optional because workflow histories recorded before v1.3 lack it.
   */
  peerNodes?: { nodeId: string; nodeType: NodeType }[];
  executionStatus: string;
  nodeStatus: string;
}

/** Result of the single migration-ready node Activity boundary (skeleton). */
export interface HcrNodeBoundaryResult {
  doableExecutionId: string;
  doableNodeId: string;
  /** Always false in the skeleton; Agent 03 flips this when real cognition is wired. */
  nodeMigrated: boolean;
  reason: string;
}

/** Durable result returned by `hcrWorkflow` for correlation/debugging. */
export interface TemporalHcrResult {
  doableProjectId: string;
  doableWorkflowId: string;
  doableExecutionId: string;
  doableNodeId: string;
  executionStatus: string;
  nodeMigrated: boolean;
  temporalWorkflowId: string;
  /** Last node result (final node once the full graph runs). */
  artifactId?: string | null;
  artifactType?: string | null;
  nodeType?: string;
  /** Full-graph trace: one entry per executed node, in execution order. */
  nodesCompleted?: string[];
  artifacts?: Array<{
    nodeType: string;
    artifactId: string | null;
    artifactType: string | null;
  }>;
}

/**
 * Why deterministic: duplicate POST /chat calls must not fork product state.
 * The caller creates Doable Workflow/Execution/Node rows first, then starts
 * Temporal with this ID. A repeated trigger with the same executionId maps to
 * the same Temporal workflow instead of a second product execution.
 *
 * The previous path had no trigger dedup. The current start seam locks one
 * active build per project in Postgres before Temporal starts.
 */
export function buildHcrWorkflowId(identity: DoableIdentity): string {
  return `hcr-${identity.executionId}`;
}

/** Input to the real ARCHITECT node Activity (Agent 03 vertical slice). */
export interface RunArchitectNodeActivityInput {
  identity: DoableIdentity;
  prompt: string;
  inputArtifactId?: string | null;
}
export interface ArchitectNodeActivityResult {
  doableProjectId: string;
  doableWorkflowId: string;
  doableExecutionId: string;
  doableNodeId: string;
  nodeType: string;
  artifactId: string | null;
  artifactType: string | null;
  nodeMigrated: true;
}

/**
 * Narrow testability hook (Agent 04): pure failure classifier shared by the
 * ARCHITECT activity. Existing `executeNode` throws plain Errors, so the
 * adapter classifies by message. Extracted here so `bun test` can verify the
 * taxonomy without a DB or Temporal server.
 *
 * - true (non-retryable): LLM JSON validation exhausted, missing records,
 *   ownership mismatches — retrying cannot succeed.
 * - false (retryable): transport/DB/embedding errors — Temporal may retry.
 */
export function isHcrDomainFailure(message: string): boolean {
  return (
    message.includes("Failed to parse/validate") ||
    message.includes("without mark_complete") ||
    message.includes("No eligible model") ||
    message.includes("Model token budget exceeded") ||
    message.includes("not found") ||
    message.includes("does not belong")
  );
}

/** Input to the failure-compensation activity (Agent 05 cutover). */
export interface MarkHcrFailedActivityInput {
  identity: DoableIdentity;
  /** Terminal error message recorded in the failure events (no secrets). */
  reason: string;
}

/** Result of the failure-compensation activity. */
export interface MarkHcrFailedActivityResult {
  doableExecutionId: string;
  doableNodeId: string;
  /** True when this call transitioned rows to FAILED; false if already FAILED. */
  markedFailed: boolean;
}

/** Input to the generic HCR node Activity (full-graph wrap). */
export interface RunHcrNodeActivityInput {
  identity: DoableIdentity;
  /** Which registry node to execute — verified against the stored row. */
  nodeType: NodeType;
  prompt: string;
  inputArtifactId?: string | null;
}

/** Result of the generic HCR node Activity. */
export interface HcrNodeActivityResult {
  doableProjectId: string;
  doableWorkflowId: string;
  doableExecutionId: string;
  doableNodeId: string;
  nodeType: NodeType;
  artifactId: string | null;
  /** Null for file-mutation nodes (SCAFFOLD and both engineers). */
  artifactType: ArtifactType | null;
  /**
   * True when the node stopped on a budget rather than finishing. The work
   * produced so far is kept; the attempt ends PARTIAL, never COMPLETE.
   */
  incomplete: boolean;
  /** The user paused the build. The node keeps its progress and must run again. */
  held?: boolean;
  nodeMigrated: true;
}

/** A node spawned by the coordinator port, ready to execute. */
export interface SpawnedHcrNode {
  nodeId: string;
  nodeType: NodeType;
  inputArtifactId: string | null;
}

/** Input to the coordinator-port Activity (mirrors `node/completed` handling). */
export interface CreateNextHcrNodesInput {
  /** Identity of the just-completed node. */
  identity: DoableIdentity;
  prompt: string;
  outputArtifactId: string | null;
  outputArtifactType: ArtifactType | null;
}

/** Coordinator decision for one completed node. */
export interface CreateNextHcrNodesResult {
  /** `spawn` → run `nextNodes`; `finalize` → run finalize activity once;
   *  `wait` → a parallel peer is still running (unreachable in the joined
   *  full-graph loop; kept for coordinator semantic parity). */
  action: "spawn" | "finalize" | "wait";
  nextNodes: SpawnedHcrNode[];
}

/** Input to the finalize-port Activity (mirrors `finalizeWorkflow`). */
export interface FinalizeHcrSliceInput {
  identity: DoableIdentity;
  /**
   * True when one or more nodes stopped on a budget. The attempt ends
   * PARTIAL and the project ends INCOMPLETE, never IDLE.
   */
  partial?: boolean;
}

/** Result of the finalize-port Activity. */
export interface FinalizeHcrSliceResult {
  doableExecutionId: string;
  /** True when this call transitioned rows to COMPLETED; false if already. */
  finalized: boolean;
}
