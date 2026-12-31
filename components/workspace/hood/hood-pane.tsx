"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useState } from "react";
import { ExternalIcon } from "@/components/icons";
import { EmptyState, Spinner } from "@/components/ui";
import type { RunSummary, RunView } from "@/src/runtime/run-graph";
import { Inspector } from "./inspector";
import { formatDuration, formatTokens, nodeAt, phaseAt, runSpan, usageOf } from "./replay";
import { ReplayBar } from "./replay-bar";

const GraphCanvas = dynamic(() => import("./graph-canvas"), {
  ssr: false,
  loading: () => (
    <div className="p-4">
      <Spinner label="Drawing the run" />
    </div>
  ),
});

const TICK_MS = 1_000;
const RELOAD_TICKS = 2;

function runName(run: RunSummary, index: number, total: number): string {
  const kind = run.isChange ? "Change" : "Build";
  const attempt = run.attempt > 1 ? `, attempt ${run.attempt}` : "";
  return `${total - index}. ${kind}${attempt}`;
}

/** How a run works underneath: who did what, with what, and when. */
export function HoodPane({ projectId, version }: { projectId: string; version: string }) {
  const [view, setView] = useState<RunView | null>(null);
  const [failed, setFailed] = useState(false);
  const [runId, setRunId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  /** Null follows the present. */
  const [moment, setMoment] = useState<number | null>(null);
  const [now, setNow] = useState(0);
  const [reload, setReload] = useState(0);

  useEffect(() => {
    let cancelled = false;
    const query = runId ? `?run=${encodeURIComponent(runId)}` : "";
    fetch(`/api/projects/${projectId}/graph${query}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Request failed");
        return response.json();
      })
      .then((data: RunView) => {
        if (cancelled) return;
        setView(data);
        setFailed(false);
        setNow(Date.now());
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, runId, version, reload]);

  const run = view?.run ?? null;
  const working = run?.nodes.some((node) => phaseAt(node, now) === "running") ?? false;
  useEffect(() => {
    if (!working) return;
    let ticks = 0;
    const timer = setInterval(() => {
      ticks += 1;
      setNow(Date.now());
      if (ticks % RELOAD_TICKS === 0) setReload((count) => count + 1);
    }, TICK_MS);
    return () => clearInterval(timer);
  }, [working]);

  const goTo = useCallback((value: number | null) => setMoment(value), []);

  if (!view) {
    return failed ? (
      <EmptyState title="This could not be loaded" description="Is Doable still running?" />
    ) : (
      <div className="p-4">
        <Spinner label="Looking under the hood" />
      </div>
    );
  }
  const span = run ? runSpan(run.nodes, now) : null;
  if (!run) {
    return (
      <EmptyState
        title="Nothing has run yet"
        description="Once a build starts, you can watch every agent here."
      />
    );
  }

  const at = moment ?? span?.end ?? now;
  const usage = usageOf(run.nodes.map((node) => nodeAt(node, at)));
  const node = run.nodes.find((item) => item.id === selected);
  const facts = [
    `${run.nodes.filter((item) => item.kind === "agent" && item.startedAt).length} agents`,
    span ? formatDuration(at - span.start) : null,
    `${formatTokens(usage.input + usage.output)} tokens`,
  ].filter(Boolean);

  return (
    <div className="flex h-full flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-4 py-2 text-[13px]">
        <select
          aria-label="Run"
          value={run.id}
          onChange={(event) => {
            setRunId(event.target.value === view.runs[0]?.id ? null : event.target.value);
            setSelected(null);
            setMoment(null);
          }}
          className="h-8 rounded-lg border border-line bg-canvas px-2 font-medium"
        >
          {view.runs.map((item, index) => (
            <option key={item.id} value={item.id}>
              {runName(item, index, view.runs.length)}
            </option>
          ))}
        </select>
        <span className="flex-1 text-muted">{facts.join(" · ")}</span>
        {view.temporal?.reachable ? (
          <a
            href={view.temporal.url}
            target="_blank"
            rel="noreferrer"
            className="flex items-center gap-1.5 text-muted hover:text-ink"
          >
            Workflow in Temporal
            <ExternalIcon className="size-3.5" />
          </a>
        ) : view.temporal ? (
          <span
            className="text-faint"
            title="Set TEMPORAL_UI_URL if the dashboard has another address."
          >
            Temporal dashboard not running
          </span>
        ) : null}
      </div>
      <div className="relative min-h-0 flex-1">
        <GraphCanvas
          key={run.id}
          graph={run}
          moment={at}
          selected={selected}
          onSelect={setSelected}
        />
        {node ? <Inspector node={node} moment={at} onClose={() => setSelected(null)} /> : null}
      </div>
      {span ? (
        <ReplayBar
          nodes={run.nodes}
          span={span}
          moment={at}
          live={working && moment === null}
          onMoment={goTo}
        />
      ) : null}
    </div>
  );
}
