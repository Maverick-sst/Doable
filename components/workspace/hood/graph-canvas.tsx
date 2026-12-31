"use client";

import "@xyflow/react/dist/style.css";
import {
  Background,
  BaseEdge,
  Controls,
  Handle,
  Position,
  ReactFlow,
  getBezierPath,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
  type ReactFlowInstance,
} from "@xyflow/react";
import { useEffect, useMemo, useState } from "react";
import { cn } from "@/components/ui";
import type { RunGraph } from "@/src/runtime/run-graph/build";
import { agentName } from "../types";
import {
  elapsedAt,
  formatDuration,
  formatTokens,
  nodeAt,
  phaseAt,
  usageOf,
  type Phase,
} from "./replay";

const COLUMN = 208;
const ROW = 104;
const CARD = 168;
/** Half of the details panel, which covers the right of the canvas. */
const PANEL_SHIFT = 170;
const FIT = { padding: 0.12, maxZoom: 1, duration: 300 };

interface AgentData extends Record<string, unknown> {
  label: string;
  meta: string;
  phase: Phase;
}

const DOT: Record<Phase, string> = {
  waiting: "bg-line-strong",
  running: "bg-brand hood-breathe",
  done: "bg-success",
  failed: "bg-danger",
};

function AgentCard({ data, selected }: NodeProps<Node<AgentData>>) {
  return (
    <div
      className={cn(
        "w-[168px] rounded-2xl border bg-canvas px-3.5 py-3 shadow-[var(--shadow-card)] transition-[border-color,opacity]",
        data.phase === "running" || selected ? "border-brand" : "border-line",
        data.phase === "waiting" && !selected && "opacity-60",
      )}
    >
      <Handle type="target" position={Position.Left} className="hood-handle" />
      <div className="flex items-center gap-2">
        <span className={cn("size-2 shrink-0 rounded-full", DOT[data.phase])} />
        <span className="truncate text-[13px] font-medium text-ink">{data.label}</span>
      </div>
      <div className="mt-1 truncate pl-4 font-mono text-[11px] text-faint">{data.meta}</div>
      <Handle type="source" position={Position.Right} className="hood-handle" />
    </div>
  );
}

/** Work passing from one agent to the next. Still when motion is reduced. */
function HandoffEdge(props: EdgeProps<Edge<{ phase: Phase }>>) {
  const wraps = props.targetX < props.sourceX;
  // Measured from the target, so parallel work joins into one line.
  const middle = props.targetY - ROW / 2;
  const path = wraps
    ? `M${props.sourceX} ${props.sourceY} C${props.sourceX + 60} ${props.sourceY},${props.sourceX + 60} ${middle},${props.sourceX} ${middle} L${props.targetX} ${middle} C${props.targetX - 60} ${middle},${props.targetX - 60} ${props.targetY},${props.targetX} ${props.targetY}`
    : getBezierPath(props)[0];
  const phase = props.data?.phase ?? "waiting";
  return (
    <>
      <BaseEdge
        path={path}
        style={{
          stroke:
            phase === "running"
              ? "var(--brand)"
              : phase === "waiting"
                ? "var(--line-strong)"
                : "var(--success)",
          strokeWidth: 1.6,
          strokeDasharray: phase === "waiting" ? "4 5" : undefined,
          opacity: phase === "running" ? 1 : 0.6,
        }}
      />
      {phase === "running"
        ? [0, 0.8].map((delay) => (
            <circle key={delay} r="3" fill="var(--brand)" className="motion-reduce:hidden">
              <animateMotion
                dur="1.6s"
                begin={`-${delay}s`}
                repeatCount="indefinite"
                path={path}
              />
            </circle>
          ))
        : null}
    </>
  );
}

const nodeTypes = { agent: AgentCard };
const edgeTypes = { handoff: HandoffEdge };
const FIXED: Record<string, string> = { CHECK: "Check", DEPLOY: "Deploy" };

export function nodeLabel(agent: string): string {
  return FIXED[agent] ?? agentName(agent);
}

export default function GraphCanvas({
  graph,
  moment,
  selected,
  onSelect,
}: {
  graph: RunGraph;
  moment: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
}) {
  const nodes = useMemo<Node<AgentData>[]>(
    () =>
      graph.nodes.map((node) => {
        const elapsed = elapsedAt(node, moment);
        const usage = usageOf([nodeAt(node, moment)]);
        const tokens = usage.input + usage.output;
        const parts = [
          elapsed === null ? null : formatDuration(elapsed),
          tokens ? `${formatTokens(tokens)} tokens` : null,
        ].filter(Boolean);
        return {
          id: node.id,
          type: "agent",
          position: { x: node.column * COLUMN, y: node.row * ROW },
          selected: node.id === selected,
          ariaLabel: nodeLabel(node.agent),
          data: {
            label: nodeLabel(node.agent),
            meta: parts.join(" · ") || "waiting",
            phase: phaseAt(node, moment),
          },
        };
      }),
    [graph, moment, selected],
  );
  const edges = useMemo<Edge<{ phase: Phase }>[]>(() => {
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    return graph.edges.map(({ from, to }) => {
      const target = byId.get(to);
      return {
        id: `${from}-${to}`,
        source: from,
        target: to,
        type: "handoff",
        focusable: false,
        data: { phase: target ? phaseAt(target, moment) : "waiting" },
      };
    });
  }, [graph, moment]);

  const [flow, setFlow] = useState<ReactFlowInstance<Node<AgentData>, Edge<{ phase: Phase }>>>();
  const count = graph.nodes.length;
  useEffect(() => {
    // After the new cards have been measured.
    const timer = setTimeout(() => void flow?.fitView(FIT), 50);
    return () => clearTimeout(timer);
  }, [flow, count]);

  function select(id: string): void {
    onSelect(id);
    const node = graph.nodes.find((item) => item.id === id);
    if (!flow || !node || id === selected) return;
    const zoom = flow.getZoom();
    void flow.setCenter(
      node.column * COLUMN + CARD / 2 + PANEL_SHIFT / zoom,
      node.row * ROW + ROW / 4,
      { zoom, duration: FIT.duration },
    );
  }

  return (
    <ReactFlow
      onInit={setFlow}
      nodes={nodes}
      edges={edges}
      nodeTypes={nodeTypes}
      edgeTypes={edgeTypes}
      onNodeClick={(_, node) => select(node.id)}
      onNodesChange={(changes) => {
        // Enter and Space select a focused node through this, not a click.
        for (const change of changes) {
          if (change.type === "select" && change.selected) select(change.id);
        }
      }}
      onPaneClick={() => onSelect(null)}
      nodesDraggable={false}
      nodesConnectable={false}
      deleteKeyCode={null}
      minZoom={0.3}
      maxZoom={1.6}
      fitView
      fitViewOptions={FIT}
    >
      <Background gap={20} size={1} color="var(--line-strong)" />
      <Controls showInteractive={false} />
    </ReactFlow>
  );
}
