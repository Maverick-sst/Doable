import type { ReactNode } from "react";
import { CloseIcon } from "@/components/icons";
import { cn } from "@/components/ui";
import type { GraphNode } from "@/src/runtime/run-graph/build";
import { nodeLabel } from "./graph-canvas";
import { elapsedAt, formatDuration, formatTokens, nodeAt, phaseAt, usageOf } from "./replay";

const PHASE_TEXT = {
  waiting: "Has not started",
  running: "Working",
  done: "Finished",
  failed: "Stopped before finishing",
} as const;

/** How strong each kind of source is drawn in the context bar. */
const SHADES = ["opacity-100", "opacity-75", "opacity-50", "opacity-30"];

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="min-w-0 rounded-xl border border-line px-3 py-2">
      <dt className="text-[11px] text-faint">{label}</dt>
      <dd className="truncate text-[13px]">{children}</dd>
    </div>
  );
}

function Heading({ children }: { children: ReactNode }) {
  return <h4 className="mb-2 mt-5 text-[12px] font-medium text-muted">{children}</h4>;
}

function Context({ context }: { context: NonNullable<GraphNode["context"]> }) {
  const kinds = new Map<string, number>();
  for (const source of context.sources) {
    if (source.included) kinds.set(source.kind, (kinds.get(source.kind) ?? 0) + 1);
  }
  const dropped = context.sources.filter((source) => !source.included);
  const share = context.limitTokens ? context.usedTokens / context.limitTokens : 0;
  return (
    <>
      <Heading>
        What it was given: {formatTokens(context.usedTokens)} of{" "}
        {formatTokens(context.limitTokens)} tokens
      </Heading>
      <div className="h-2 overflow-hidden rounded-full bg-hover">
        <div
          className="h-full rounded-full bg-brand"
          style={{ width: `${Math.min(100, Math.max(1, share * 100))}%` }}
        />
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[12px] text-muted">
        {[...kinds].map(([kind, count], index) => (
          <li key={kind} className="flex items-center gap-1.5">
            <span className={cn("size-1.5 rounded-full bg-brand", SHADES[index % SHADES.length])} />
            {kind.replaceAll("-", " ")} × {count}
          </li>
        ))}
      </ul>
      {dropped.length ? (
        <details className="mt-2 text-[12px] text-muted">
          <summary>{dropped.length} left out</summary>
          <ul className="mt-1 space-y-0.5 font-mono text-[11px]">
            {dropped.map((source, index) => (
              <li key={index} className="truncate">
                {source.label || source.kind}
                {source.reason ? ` (${source.reason})` : ""}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

export function Inspector({
  node: full,
  moment,
  onClose,
}: {
  node: GraphNode;
  moment: number;
  onClose: () => void;
}) {
  const node = nodeAt(full, moment);
  const usage = usageOf([node]);
  const elapsed = elapsedAt(full, moment);
  return (
    <aside
      aria-label={`${nodeLabel(node.agent)} details`}
      className="absolute inset-y-0 right-0 z-10 w-[min(340px,100%)] overflow-y-auto border-l border-line bg-canvas p-4 shadow-[var(--shadow-popover)]"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <h3 className="text-[15px] font-medium">{nodeLabel(node.agent)}</h3>
          <p className="text-[13px] text-muted">
            {PHASE_TEXT[phaseAt(full, moment)]}
            {elapsed === null ? "" : ` · ${formatDuration(elapsed)}`}
          </p>
        </div>
        <button
          type="button"
          aria-label="Close details"
          onClick={onClose}
          className="grid size-7 place-items-center rounded-lg text-muted hover:bg-hover hover:text-ink"
        >
          <CloseIcon />
        </button>
      </div>
      {node.failureReason ? (
        <p className="mt-3 rounded-xl border border-danger-line bg-danger-soft px-3 py-2 text-[12.5px] text-danger">
          {node.failureReason}
        </p>
      ) : null}
      {node.kind === "agent" ? (
        <dl className="mt-4 grid grid-cols-2 gap-2">
          <Fact label="Model">
            <span title={node.calls.at(-1)?.model}>{node.calls.at(-1)?.model || "none yet"}</span>
          </Fact>
          <Fact label="Model calls">{node.calls.length}</Fact>
          <Fact label="Tokens in / out">
            {formatTokens(usage.input)} / {formatTokens(usage.output)}
          </Fact>
          <Fact label="Read from cache">
            {usage.input ? `${Math.round((usage.cached / usage.input) * 100)}%` : "0%"}
          </Fact>
        </dl>
      ) : (
        <p className="mt-4 text-[13px] text-muted">
          {node.kind === "check"
            ? "Runs in the sandbox, without a model: install, build, tests, then the app in a browser. Details has every step."
            : "Puts the approved files live. Details has every step."}
        </p>
      )}
      {node.context ? <Context context={node.context} /> : null}
      {node.steps.length ? (
        <>
          <Heading>Steps</Heading>
          <ol className="space-y-1.5">
            {node.steps.map((step) => (
              <li
                key={step.id}
                className="flex items-center gap-2 rounded-lg bg-code px-2.5 py-1.5 font-mono text-[11.5px]"
              >
                <span className={cn("shrink-0", step.status === "failed" && "text-danger")}>
                  {step.label}
                </span>
                <span className="min-w-0 flex-1 truncate text-subject" title={step.subject ?? ""}>
                  {step.subject}
                </span>
                <span className="shrink-0 text-faint">
                  {step.durationMs === null ? "now" : formatDuration(step.durationMs)}
                </span>
              </li>
            ))}
          </ol>
        </>
      ) : null}
      {node.made.length ? (
        <>
          <Heading>Made</Heading>
          <ul className="space-y-1.5 text-[12.5px]">
            {node.made.map((item) => (
              <li key={`${item.type}-${item.version}`} className="flex justify-between gap-3">
                <span className="first-letter:uppercase">
                  {item.type.replaceAll("_", " ").toLowerCase()}
                </span>
                <span className="text-faint">version {item.version}</span>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </aside>
  );
}
