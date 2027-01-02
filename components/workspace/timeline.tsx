"use client";

import { memo, useEffect, useState, type ReactNode } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { BrandMark } from "@/components/brand";
import {
  CheckIcon,
  ChecklistIcon,
  ChevronIcon,
  CloseIcon,
  CloudIcon,
  EyeIcon,
} from "@/components/icons";
import { Badge, Button, cn, statusTone } from "@/components/ui";
import { agentName, type Criterion, type TimelineItem } from "./types";

type Item<K extends TimelineItem["kind"]> = Extract<TimelineItem, { kind: K }>;

/** Older items of a long project wait behind a button: each costs layout time. */
const LATEST_ITEMS = 60;

const OUTCOMES = {
  pass: { tone: "success", label: "Works" },
  fail: { tone: "danger", label: "Broken" },
  cannot_check: { tone: "neutral", label: "Can't check" },
  none: { tone: "warning", label: "Not checked" },
} as const;

/** Models write Markdown. Raw HTML in it is shown as text, never rendered. */
function RichText({ text }: { text: string }) {
  return (
    <div className="prose-chat min-w-0 break-words text-[14px] leading-6">
      <Markdown remarkPlugins={[remarkGfm]}>{text}</Markdown>
    </div>
  );
}

function Row({ mark, children }: { mark?: ReactNode; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <span className="grid size-7 shrink-0 place-items-center">
        {mark ?? <BrandMark className="size-6" />}
      </span>
      <div className="min-w-0 flex-1 pt-0.5">{children}</div>
    </div>
  );
}

function StateIcon({ status }: { status: "running" | "done" | "failed" }) {
  if (status === "running") {
    return (
      <span
        role="img"
        aria-label="Running"
        className="size-3.5 shrink-0 animate-spin rounded-full border-2 border-line-strong border-t-brand"
      />
    );
  }
  return status === "done" ? (
    <CheckIcon className="size-3.5 shrink-0 text-faint" />
  ) : (
    <CloseIcon className="size-3.5 shrink-0 text-danger" />
  );
}

type StepItem = Item<"agent">["steps"][number];

function Step({ step }: { step: StepItem }) {
  const line = (
    <>
      <StateIcon status={step.status} />
      <span className="shrink-0 text-muted">{step.label}</span>
      <span className="truncate text-subject" title={step.subject ?? undefined}>
        {step.subject}
      </span>
    </>
  );
  const box = "flex items-center gap-2 rounded-lg bg-raised px-3 py-2 font-mono text-[12px]";
  if (!step.detail) return <li className={box}>{line}</li>;
  return (
    <li>
      <details className="group">
        <summary className={cn(box, "list-none hover:bg-line")}>
          {line}
          <ChevronIcon className="ml-auto size-3.5 shrink-0 text-faint group-open:rotate-90" />
        </summary>
        <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-code p-3 text-[11px] leading-5 text-code-foreground">
          {step.detail}
        </pre>
      </details>
    </li>
  );
}

/** Every step of an agent, read once someone asks and again as it works on. */
function useAllSteps(url: string, open: boolean, version: string): {
  steps: StepItem[] | null;
  failed: boolean;
} {
  const [steps, setSteps] = useState<StepItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    fetch(url, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Request failed");
        return response.json();
      })
      .then((data: { steps: StepItem[] }) => {
        if (cancelled) return;
        setSteps(data.steps);
        setFailed(false);
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [open, url, version]);
  return { steps, failed };
}

const LONG_NOTE_CHARS = 500;

/** An agent's own summary. A long one is folded, never cut off. */
function Note({ text }: { text: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > LONG_NOTE_CHARS;
  return (
    <div className="mt-1 text-muted">
      <div
        className={cn(
          long && !open &&
            "max-h-48 overflow-hidden [mask-image:linear-gradient(black_70%,transparent)]",
        )}
      >
        <RichText text={text} />
      </div>
      {long ? (
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="mt-1 text-[12.5px] text-faint hover:text-ink"
        >
          {open ? "Show less" : "Show the whole summary"}
        </button>
      ) : null}
    </div>
  );
}

function AgentItem({ item, projectId }: { item: Item<"agent">; projectId: string }) {
  const [open, setOpen] = useState(false);
  const running = item.status === "RUNNING";
  const all = useAllSteps(
    `/api/projects/${projectId}/timeline/${item.id}`,
    open,
    JSON.stringify([item.status, item.stepCount, item.steps]),
  );
  const steps = open && all.steps ? all.steps : item.steps;
  const hidden = Math.max(0, item.stepCount - steps.length);
  return (
    <Row
      mark={
        <span className="grid size-6 place-items-center rounded-full border border-line bg-canvas">
          <StateIcon
            status={running ? "running" : item.status === "COMPLETED" ? "done" : "failed"}
          />
        </span>
      }
    >
      <div className="text-[13.5px] font-medium">{agentName(item.agent)}</div>
      {item.note ? <Note text={item.note} /> : null}
      {item.failureReason ? (
        <p className="mt-1 break-words text-[13px] text-danger">{item.failureReason}</p>
      ) : null}
      {steps.length > 0 ? (
        <ol className="mt-2 space-y-1.5">
          {steps.map((step) => (
            <Step key={step.id} step={step} />
          ))}
        </ol>
      ) : null}
      {open && !all.steps ? (
        <p role="status" className="mt-2 text-[12.5px] text-faint">
          {all.failed ? "The steps could not be loaded." : "Loading the steps…"}
        </p>
      ) : null}
      {hidden > 0 || open ? (
        <button
          type="button"
          onClick={() => setOpen(!open)}
          className="mt-1.5 text-[12.5px] text-faint hover:text-ink"
        >
          {open ? "Hide steps" : `Show ${hidden} ${running ? "earlier " : ""}step${hidden === 1 ? "" : "s"}`}
        </button>
      ) : null}
    </Row>
  );
}

function PlanItem({
  item,
  ready,
  busy,
  onApprove,
  onRevise,
}: {
  item: Item<"plan">;
  ready: boolean;
  busy: boolean;
  onApprove: () => void;
  onRevise: () => void;
}) {
  return (
    <Row mark={<ChecklistIcon className="size-4 text-brand" />}>
      <section aria-label="Plan" className="rounded-2xl border border-success-line bg-canvas">
        <h3 className="border-b border-line px-4 py-3 text-[14px] font-medium text-brand">
          {item.decided ? "The plan" : "Here is the plan"}
        </h3>
        <div className="space-y-3 px-4 py-3">
          <ul className="space-y-1.5 text-[14px] leading-6">
            {item.features.map((feature) => (
              <li key={feature} className="flex gap-2">
                <CheckIcon className="mt-1.5 size-3.5 shrink-0 text-brand" />
                {feature}
              </li>
            ))}
          </ul>
          {item.features.length === 0 ? <RichText text={item.summary} /> : null}
          {ready ? (
            <div className="flex flex-wrap gap-2 pt-1">
              <Button variant="go" className="h-9 px-4" disabled={busy} onClick={onApprove}>
                Looks good, build it
              </Button>
              <Button
                variant="secondary"
                className="h-9 px-4"
                disabled={busy}
                onClick={onRevise}
              >
                Request changes
              </Button>
            </div>
          ) : null}
        </div>
      </section>
    </Row>
  );
}

export function CriteriaList({ criteria }: { criteria: Criterion[] }) {
  return (
    <ul className="space-y-2.5 text-[13px]">
      {criteria.map((item) => {
        const outcome = OUTCOMES[item.outcome ?? "none"];
        return (
          <li key={item.id}>
            <div className="flex items-start justify-between gap-3">
              <span>{item.criterion}</span>
              <span className="shrink-0">
                <Badge tone={outcome.tone}>{outcome.label}</Badge>
              </span>
            </div>
            {item.observed && item.outcome !== "pass" ? (
              <p className="mt-0.5 text-[12px] text-muted">{item.observed}</p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

const CHECK_TITLES: Record<string, string> = {
  RUNNING: "Checking the app",
  PASSED: "The app works",
  FAILED: "The check found problems",
  BLOCKED: "The app could not be checked",
  TIMED_OUT: "The check took too long",
};

function CheckItem({
  item,
  criteria,
}: {
  item: Item<"check">;
  /** Only for the latest check: results are kept per project. */
  criteria: Criterion[] | null;
}) {
  const passing = criteria?.filter((entry) => entry.status === "PASSING").length ?? 0;
  return (
    <Row mark={<EyeIcon className="size-4 text-brand" />}>
      <section aria-label="Check" className="overflow-hidden rounded-2xl border border-line bg-canvas">
        <div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3">
          <h3 className="text-[14px] font-medium">
            {CHECK_TITLES[item.status] ?? "Check"}
          </h3>
          {criteria && criteria.length > 0 ? (
            <Badge tone={statusTone(item.status)}>
              {passing} of {criteria.length} work
            </Badge>
          ) : null}
        </div>
        <div className="space-y-3 px-4 py-3">
          <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-[12.5px] text-muted">
            {item.steps.map((step) => (
              <li key={step.name} className="flex items-center gap-1.5">
                <StateIcon status={step.status === "failed" ? "failed" : "done"} />
                {step.name}
                {step.status === "skipped" ? " (skipped)" : ""}
              </li>
            ))}
            {item.status === "RUNNING" ? (
              <li className="flex items-center gap-1.5">
                <StateIcon status="running" /> working
              </li>
            ) : null}
          </ul>
          {item.screenshotUrl ? (
            // eslint-disable-next-line @next/next/no-img-element -- local evidence
            <img
              src={item.screenshotUrl}
              alt="The app during this check"
              className="max-h-56 w-full rounded-lg border border-line object-cover object-top"
            />
          ) : null}
          {criteria && criteria.length > 0 ? (
            <details open={item.status === "FAILED"}>
              <summary className="text-[12.5px] text-faint hover:text-ink">
                What was checked
              </summary>
              <div className="mt-2.5">
                <CriteriaList criteria={criteria} />
              </div>
            </details>
          ) : null}
        </div>
      </section>
    </Row>
  );
}

const DEPLOY_TITLES: Record<string, string> = {
  RUNNING: "Deploying",
  LIVE: "Live",
  SUPERSEDED: "Deployed, since replaced",
  FAILED: "The deployment failed",
  STOPPED: "Deployed, since stopped",
};

function DeployItem({ item, onOpen }: { item: Item<"deploy">; onOpen: () => void }) {
  return (
    <Row mark={<CloudIcon className="size-4 text-brand" />}>
      <section
        aria-label="Deployment"
        className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-2xl border border-line bg-canvas px-4 py-3 text-[14px]"
      >
        <StateIcon
          status={
            item.status === "RUNNING" ? "running" : item.status === "FAILED" ? "failed" : "done"
          }
        />
        <span className="font-medium">
          {item.isRestore && item.status === "LIVE"
            ? "Live again"
            : (DEPLOY_TITLES[item.status] ?? item.status)}
        </span>
        {item.status === "LIVE" && item.url ? (
          <a
            href={item.url}
            target="_blank"
            rel="noreferrer"
            className="font-mono text-[12.5px] text-brand hover:underline"
          >
            {item.url}
          </a>
        ) : null}
        <button
          type="button"
          onClick={onOpen}
          className="ml-auto text-[12.5px] text-faint hover:text-ink"
        >
          Details
        </button>
        {item.failureReason ? (
          <p className="w-full break-words text-[13px] text-danger">{item.failureReason}</p>
        ) : null}
      </section>
    </Row>
  );
}

function UserMessage({ text, readBy = null }: { text: string; readBy?: string[] | null }) {
  return (
    <div className="ml-auto w-fit max-w-[85%]">
      <div className="whitespace-pre-wrap break-words rounded-2xl rounded-br-md border border-line bg-accent-soft px-4 py-2.5 text-[14px] leading-6">
        {text}
      </div>
      {readBy ? (
        <p className="mt-1 text-right text-[12px] text-faint">
          {readBy.length > 0
            ? `Read by ${readBy.map((agent) => agentName(agent)).join(", ")}`
            : "Not read yet"}
        </p>
      ) : null}
    </div>
  );
}

interface RowProps {
  item: TimelineItem;
  projectId: string;
  /** Only for the latest check. */
  criteria: Criterion[] | null;
  planReady: boolean;
  busy: boolean;
  onApprove: () => void;
  onRevise: () => void;
  onOpenDeploy: () => void;
}

/** Every reload brings new objects, most of them equal to the ones on screen. */
function sameRow(a: RowProps, b: RowProps): boolean {
  return (Object.keys(a) as (keyof RowProps)[]).every(
    (key) =>
      a[key] === b[key] ||
      ((key === "item" || key === "criteria") &&
        JSON.stringify(a[key]) === JSON.stringify(b[key])),
  );
}

const TimelineRow = memo(function TimelineRow({
  item,
  projectId,
  criteria,
  planReady,
  busy,
  onApprove,
  onRevise,
  onOpenDeploy,
}: RowProps) {
  switch (item.kind) {
    case "message":
      return item.role === "user" ? (
        <UserMessage text={item.text} readBy={item.readBy} />
      ) : (
        <Row>
          <RichText text={item.text} />
        </Row>
      );
    case "summary":
      return (
        <details className="text-[13px] text-muted">
          <summary className="flex cursor-pointer list-none items-center gap-3 before:h-px before:flex-1 before:bg-line after:h-px after:flex-1 after:bg-line">
            Your agents read a summary of everything above
          </summary>
          <div className="mt-3 rounded-xl bg-hover px-4 py-3">
            <RichText text={item.text} />
          </div>
        </details>
      );
    case "plan":
      return (
        <PlanItem
          item={item}
          ready={planReady}
          busy={busy}
          onApprove={onApprove}
          onRevise={onRevise}
        />
      );
    case "agent":
      return <AgentItem item={item} projectId={projectId} />;
    case "check":
      return <CheckItem item={item} criteria={criteria} />;
    case "deploy":
      return <DeployItem item={item} onOpen={onOpenDeploy} />;
  }
}, sameRow);

/** Memoized, so typing a message does not render the conversation again. */
export const Timeline = memo(function Timeline({
  projectId,
  items,
  pending,
  thinking,
  criteria,
  planReady,
  busy,
  onApprove,
  onRevise,
  onOpenDeploy,
}: {
  /** The callbacks must be stable, or every render reaches every row. */
  projectId: string;
  items: TimelineItem[];
  pending: string | null;
  thinking: boolean;
  criteria: Criterion[];
  planReady: boolean;
  busy: boolean;
  onApprove: () => void;
  onRevise: () => void;
  onOpenDeploy: () => void;
}) {
  const [all, setAll] = useState(false);
  const latestCheck = items.findLast((item) => item.kind === "check");
  const earlier = all ? 0 : Math.max(0, items.length - LATEST_ITEMS);
  return (
    <div className="space-y-5">
      {earlier > 0 ? (
        <button
          type="button"
          onClick={() => setAll(true)}
          className="mx-auto block rounded-full border border-line px-3.5 py-1.5 text-[12.5px] text-muted hover:text-ink"
        >
          Show {earlier} earlier
        </button>
      ) : null}
      {items.slice(earlier).map((item) => (
        <TimelineRow
          key={item.id}
          item={item}
          projectId={projectId}
          criteria={item === latestCheck ? criteria : null}
          planReady={item.kind === "plan" && planReady}
          busy={item.kind === "plan" && busy}
          onApprove={onApprove}
          onRevise={onRevise}
          onOpenDeploy={onOpenDeploy}
        />
      ))}
      {pending ? <UserMessage text={pending} /> : null}
      {thinking ? (
        <Row>
          <span className="flex items-center gap-2 pt-1 text-[13.5px] text-muted">
            <StateIcon status="running" /> Thinking
          </span>
        </Row>
      ) : null}
    </div>
  );
});
