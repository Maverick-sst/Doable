import { NodeStatus, NodeType } from "@prisma/client";

export type TransitionEntry = {
  nextNodes: NodeType[]; // Usually 1; SCAFFOLD fans out to both engineers
  order: number; // Node order in the execution
};

/**
 * Keyed by the node that finished, not by its artifact: SCAFFOLD produces
 * files rather than an artifact, yet still has successors.
 */
export const HCR_TRANSITION_MAP: Partial<Record<NodeType, TransitionEntry>> = {
  [NodeType.ARCHITECT]: { nextNodes: [NodeType.RESEARCH], order: 2 },
  [NodeType.RESEARCH]: { nextNodes: [NodeType.PRD_REVIEWER], order: 3 },
  [NodeType.PRD_REVIEWER]: { nextNodes: [NodeType.PLANNER], order: 4 },
  [NodeType.PLANNER]: { nextNodes: [NodeType.SCAFFOLD], order: 5 },
  [NodeType.SCAFFOLD]: {
    nextNodes: [NodeType.FRONTEND_ENG, NodeType.BACKEND_ENG],
    order: 6,
  },
  // Which of these really run depends on the change plan; see change-run.ts.
  [NodeType.CHANGE_PLANNER]: { nextNodes: [NodeType.SCAFFOLD], order: 5 },
};

/** Fixed positions of the nodes that write files, in builds and changes. */
export const HCR_NODE_ORDER: Partial<Record<NodeType, number>> = {
  [NodeType.SCAFFOLD]: 5,
  [NodeType.FRONTEND_ENG]: 6,
  [NodeType.BACKEND_ENG]: 6,
};

/**
 * Successors of a finished node, or null when the graph ends there.
 *
 * A node that stopped on its budget has no successors: engineers must not
 * build on half a scaffold. The attempt ends PARTIAL and resumes at that node.
 */
export function nextTransition(node: {
  type: NodeType;
  status: NodeStatus;
}): TransitionEntry | null {
  if (node.status === NodeStatus.INCOMPLETE) return null;
  return HCR_TRANSITION_MAP[node.type] ?? null;
}
