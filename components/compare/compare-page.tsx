"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "@/components/app-shell";
import { Composer } from "@/components/composer";
import { EmptyState, Spinner, cn } from "@/components/ui";
import { formatDuration, formatTokens } from "@/components/workspace/hood/replay";
import type { ComparedRun } from "@/src/runtime/comparison";

const POLL_MS = 3_000;

type Runs = [ComparedRun, ComparedRun];

function stateOf(run: ComparedRun): string {
  if (run.paused) return "Paused";
  if (run.status === "IN_PROGRESS") return "Building";
  if (run.checking) return "Checking";
  if (run.status === "FAILED") return "Stopped";
  if (run.status === "INCOMPLETE") return "Not finished";
  if (run.check === "PASSED") return "Works";
  return run.check ? "Has problems" : "Ready";
}

function modelName(run: ComparedRun): string {
  return run.model?.slice(run.model.indexOf(":") + 1) ?? run.name;
}

const isBusy = (run: ComparedRun): boolean => run.status === "IN_PROGRESS" || run.checking;

/** One line of the table. `better` says whether less or more of it is good. */
interface Measure {
  label: string;
  value: (run: ComparedRun) => number | null;
  show: (run: ComparedRun) => string;
  better?: "less" | "more";
}

const MEASURES: Measure[] = [
  {
    label: "What works",
    value: (run) => (run.criteria.total ? run.criteria.passing / run.criteria.total : null),
    show: (run) =>
      run.criteria.total ? `${run.criteria.passing} of ${run.criteria.total}` : "Not checked",
    better: "more",
  },
  {
    label: "Time at work",
    value: (run) => run.workMs,
    show: (run) => formatDuration(run.workMs),
    better: "less",
  },
  {
    label: "Tokens",
    value: (run) => run.tokens,
    show: (run) => formatTokens(run.tokens),
    better: "less",
  },
  {
    label: "Cost",
    value: (run) => run.costUsd,
    show: (run) => (run.costUsd === null ? "Unknown" : `$${run.costUsd.toFixed(2)}`),
    better: "less",
  },
  {
    label: "Code",
    value: () => null,
    show: (run) => `${run.files} files, ${run.lines.toLocaleString("en")} lines`,
  },
];

/** Which side is ahead; nobody is until both have finished. */
function leader(measure: Measure, runs: Runs): number | null {
  const [a, b] = runs.map(measure.value);
  if (!measure.better || runs.some(isBusy) || a === null || b === null || a === b) return null;
  return a < b === (measure.better === "less") ? 0 : 1;
}

function RunCard({ run, title }: { run: ComparedRun; title: string }) {
  return (
    <section
      aria-label={run.name}
      className="min-w-0 overflow-hidden rounded-2xl border border-line bg-canvas"
    >
      <div className="flex items-center gap-3 px-4 py-3">
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[14px] font-semibold text-ink">
            {title}
          </h2>
          <p className="flex items-center gap-1.5 text-[12.5px] text-muted">
            {isBusy(run) && !run.paused ? (
              <span className="size-1.5 animate-pulse rounded-full bg-brand" />
            ) : null}
            {stateOf(run)}
          </p>
        </div>
        <Link
          href={`/projects/${run.projectId}`}
          className="inline-flex h-8 shrink-0 items-center rounded-lg border border-line px-3 text-[12.5px] font-medium text-ink hover:bg-hover"
        >
          Open
        </Link>
      </div>
      <div className="aspect-video border-t border-line bg-rail">
        {run.screenshotUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={run.screenshotUrl}
            alt={`The app built by ${run.model ?? run.name}`}
            className="size-full object-cover object-top"
          />
        ) : (
          <div className="grid size-full place-items-center px-6 text-center text-[13px] text-muted">
            {isBusy(run) ? <Spinner label="At work" /> : (run.failureReason ?? "No picture yet")}
          </div>
        )}
      </div>
    </section>
  );
}

export function ComparePage({ branchId }: { branchId: string }) {
  const [runs, setRuns] = useState<Runs | null>(null);
  const [missing, setMissing] = useState(false);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch(`/api/compare/${branchId}`, { cache: "no-store" });
      if (response.status === 404) setMissing(true);
      if (response.ok) setRuns(((await response.json()) as { runs: Runs }).runs);
    } catch {
      // The last numbers stay until the next poll.
    }
  }, [branchId]);

  useEffect(() => {
    if (missing) return;
    const first = setTimeout(() => void load(), 0);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void load();
    }, POLL_MS);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [load, missing]);

  async function askBoth(): Promise<void> {
    if (!runs) return;
    setBusy(true);
    setError(null);
    const answers = await Promise.all(
      runs.map((run) =>
        fetch(`/api/projects/${run.projectId}/chat`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ prompt: text.trim() }),
        }).then(
          (response) => response.ok,
          () => false,
        ),
      ),
    );
    const failed = runs.filter((_, index) => !answers[index]);
    if (failed.length > 0) {
      setError(`Not started: ${failed.map((run) => run.name).join(", ")}`);
    } else {
      setText("");
    }
    await load();
    setBusy(false);
  }

  if (missing) {
    return (
      <AppShell padded>
        <EmptyState
          title="There is nothing to compare"
          description="One of the two projects was deleted."
          action={
            <Link href="/" className="text-[13px] text-brand hover:underline">
              Back to Home
            </Link>
          }
        />
      </AppShell>
    );
  }

  return (
    <AppShell padded>
      <h1 className="text-[26px] font-semibold tracking-[-0.035em] text-ink">Compare</h1>
      {runs ? (
        <>
          <div className="mt-6 grid grid-cols-2 gap-3 sm:gap-5">
            {runs.map((run) => (
              <RunCard
                key={run.projectId}
                run={run}
                // With one model for both, only their names tell them apart.
                title={runs[0].model === runs[1].model ? run.name : modelName(run)}
              />
            ))}
          </div>
          <table className="mt-5 w-full table-fixed text-left text-[13.5px]">
            <caption className="sr-only">Results</caption>
            <tbody>
              {MEASURES.map((measure) => {
                const ahead = leader(measure, runs);
                return (
                  <tr key={measure.label} className="border-b border-line">
                    {runs.map((run, index) => (
                      <td key={run.projectId} className="px-4 py-2.5 align-top">
                        <span className="block text-[12px] text-faint">{measure.label}</span>
                        <span
                          className={cn(
                            "tabular-nums",
                            ahead === index ? "font-semibold text-success" : "text-ink",
                          )}
                        >
                          {measure.show(run)}
                          {ahead === index ? <span className="sr-only"> (better)</span> : null}
                        </span>
                      </td>
                    ))}
                  </tr>
                );
              })}
            </tbody>
          </table>
          <div className="mx-auto mt-8 max-w-[760px]">
            {error ? (
              <p role="alert" className="mb-2 text-[13px] text-danger">
                {error}
              </p>
            ) : null}
            <Composer
              value={text}
              onChange={setText}
              onSubmit={() => void askBoth()}
              label="Ask both for a change"
              placeholder={
                runs.some(isBusy) ? "You can ask both once they are done" : "Ask both for a change"
              }
              disabled={runs.some((run) => run.status !== "IDLE" || run.checking)}
              busy={busy}
            />
          </div>
        </>
      ) : (
        <div className="mt-6">
          <Spinner label="Reading both" />
        </div>
      )}
    </AppShell>
  );
}
