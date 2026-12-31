import { useEffect, useRef, useState } from "react";
import { cn } from "@/components/ui";
import type { GraphNode } from "@/src/runtime/run-graph/build";
import { formatDuration, phaseAt } from "./replay";

const FRAME_MS = 50;
/** A whole run plays in about this long, however long it really took. */
const PLAY_MS = 12_000;

/** Bars that overlap in time get their own lane. */
function lanes(nodes: GraphNode[], end: number): { node: GraphNode; from: number; to: number; lane: number }[] {
  const free: number[] = [];
  return nodes
    .filter((node) => node.startedAt)
    .map((node) => ({
      node,
      from: Date.parse(node.startedAt ?? ""),
      to: node.finishedAt ? Date.parse(node.finishedAt) : end,
    }))
    .sort((a, b) => a.from - b.from)
    .map((bar) => {
      const found = free.findIndex((until) => until <= bar.from);
      const lane = found === -1 ? free.length : found;
      free[lane] = bar.to;
      return { ...bar, lane };
    });
}

export function ReplayBar({
  nodes,
  span,
  moment,
  live,
  onMoment,
}: {
  nodes: GraphNode[];
  span: { start: number; end: number };
  moment: number;
  /** The run is still going and the bar follows it. */
  live: boolean;
  /** Null goes back to the present. */
  onMoment: (moment: number | null) => void;
}) {
  const [playing, setPlaying] = useState(false);
  const at = useRef(moment);
  const length = span.end - span.start;

  useEffect(() => {
    if (!playing) return;
    const timer = setInterval(() => {
      at.current += (length / PLAY_MS) * FRAME_MS;
      if (at.current >= span.end) {
        setPlaying(false);
        onMoment(null);
      } else {
        onMoment(at.current);
      }
    }, FRAME_MS);
    return () => clearInterval(timer);
  }, [playing, length, span.end, onMoment]);

  const bars = lanes(nodes, span.end);
  const height = Math.max(1, ...bars.map((bar) => bar.lane + 1)) * 9;
  return (
    <div className="flex shrink-0 items-center gap-3 border-t border-line px-4 py-3 text-[12px] text-muted">
      <button
        type="button"
        onClick={() => {
          if (!playing) at.current = moment >= span.end ? span.start : moment;
          setPlaying(!playing);
        }}
        className="h-7 w-16 shrink-0 rounded-lg border border-line font-medium text-ink hover:bg-hover"
      >
        {playing ? "Pause" : "Replay"}
      </button>
      <div className="relative min-w-0 flex-1 py-1">
        <div className="relative" style={{ height }}>
          {bars.map(({ node, from, to, lane }) => (
            <span
              key={node.id}
              className={cn(
                "absolute h-[6px] min-w-[3px] rounded-full",
                {
                  waiting: "bg-line-strong opacity-50",
                  running: "bg-brand",
                  done: "bg-success opacity-70",
                  failed: "bg-danger",
                }[phaseAt(node, moment)],
              )}
              style={{
                top: lane * 9,
                left: `${((from - span.start) / length) * 100}%`,
                width: `${(Math.max(0, to - from) / length) * 100}%`,
              }}
            />
          ))}
          <span
            className="absolute -inset-y-1.5 w-[2px] rounded-full bg-ink"
            style={{ left: `${Math.min(100, ((moment - span.start) / length) * 100)}%` }}
          />
        </div>
        <input
          type="range"
          aria-label="Moment in the run"
          aria-valuetext={`${formatDuration(moment - span.start)} into the run`}
          min={span.start}
          max={span.end}
          step={Math.max(1, Math.round(length / 500))}
          value={Math.min(moment, span.end)}
          onChange={(event) => {
            setPlaying(false);
            const value = Number(event.target.value);
            onMoment(value >= span.end ? null : value);
          }}
          className="absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
        />
      </div>
      <span className="w-24 shrink-0 text-right font-mono text-[11.5px]">
        {live ? "live" : `${formatDuration(moment - span.start)} / ${formatDuration(length)}`}
      </span>
    </div>
  );
}
