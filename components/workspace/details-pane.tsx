"use client";

import { useEffect, useState, type ReactNode } from "react";
import { DeployPanel } from "@/components/deploy-panel";
import { GitHubPanel } from "@/components/github-panel";
import { Badge, Button, cn, statusTone } from "@/components/ui";
import { CriteriaList } from "./timeline";
import {
  agentName,
  type Criterion,
  type ProjectStatus,
  type Verification,
} from "./types";

export type DetailsTab = "deploy" | "checks" | "github" | "documents";

const TABS: { id: DetailsTab; label: string }[] = [
  { id: "deploy", label: "Deploy" },
  { id: "checks", label: "Checks" },
  { id: "github", label: "GitHub" },
  { id: "documents", label: "Documents" },
];

interface Artifact {
  id: string;
  type: string;
  version: number;
  producedBy: string;
  content: unknown;
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-canvas p-4">
      <h3 className="mb-3 text-[14px] font-medium">{title}</h3>
      {children}
    </section>
  );
}

function Documents({ projectId, version }: { projectId: string; version: string }) {
  const [artifacts, setArtifacts] = useState<Artifact[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`/api/projects/${projectId}/artifacts`, { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { artifacts?: Artifact[] }) => {
        if (!cancelled) setArtifacts(data.artifacts ?? []);
      })
      .catch(() => {
        if (!cancelled) setArtifacts([]);
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, version]);

  return (
    <Section title="What the agents wrote for each other">
      {artifacts?.length === 0 ? (
        <p className="text-[13px] text-muted">Nothing yet.</p>
      ) : null}
      <div className="space-y-1.5">
        {artifacts?.map((artifact) => (
          <details key={artifact.id} className="rounded-xl bg-raised px-3 py-2">
            <summary className="flex items-center gap-2 text-[13px]">
              <span className="min-w-0 flex-1 truncate first-letter:uppercase">
                {artifact.type.replaceAll("_", " ").toLowerCase()}
              </span>
              <span className="text-faint">{agentName(artifact.producedBy)}</span>
              <Badge>v{artifact.version}</Badge>
            </summary>
            <pre className="mt-2 max-h-96 overflow-auto whitespace-pre-wrap rounded-lg bg-code p-3 text-[11px] leading-5 text-code-foreground">
              {JSON.stringify(artifact.content, null, 2)}
            </pre>
          </details>
        ))}
      </div>
    </Section>
  );
}

/** By step name; null while loading. Long, so it is read only while it is on screen. */
function useStepOutput(
  projectId: string,
  report: Verification | null,
): Record<string, string> | null {
  const [output, setOutput] = useState<Record<string, string> | null>(null);
  const id = report?.id;
  const updatedAt = report?.updatedAt;
  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    fetch(`/api/projects/${projectId}/verifications/${id}`, { cache: "no-store" })
      .then((response) => {
        if (!response.ok) throw new Error("Request failed");
        return response.json();
      })
      .then((data: { verification: { steps: { name: string; output: string }[] | null } }) => {
        if (cancelled) return;
        const steps = data.verification.steps ?? [];
        setOutput(Object.fromEntries(steps.map((step) => [step.name, step.output || "No output."])));
      })
      .catch(() => {
        if (!cancelled) setOutput({});
      });
    return () => {
      cancelled = true;
    };
  }, [projectId, id, updatedAt]);
  return output;
}

function Checks({
  projectId,
  verification,
  criteria,
  status,
  disabled,
  onCheck,
}: {
  projectId: string;
  verification: Verification | null;
  criteria: Criterion[];
  status: ProjectStatus;
  disabled: boolean;
  onCheck: () => void;
}) {
  const output = useStepOutput(projectId, verification);
  const execution = status.build?.execution;
  const ids = [
    ["Run", execution?.id],
    ["Temporal workflow", execution?.temporalWorkflowId],
    ["Check", verification?.id],
    ["Files", verification?.snapshotHash],
  ];
  return (
    <>
      <Section title="Latest check">
        <div className="flex items-center justify-between gap-3">
          {verification ? (
            <Badge tone={statusTone(verification.status)}>
              {verification.status.replaceAll("_", " ").toLowerCase()}
            </Badge>
          ) : (
            <p className="text-[13px] text-muted">The app has not been checked.</p>
          )}
          <Button variant="secondary" disabled={disabled} onClick={onCheck}>
            Run the check
          </Button>
        </div>
        <div className="mt-3 space-y-1.5">
          {verification?.steps?.map((step) => (
            <details key={step.name} className="rounded-xl bg-raised px-3 py-2">
              <summary className="flex items-center gap-2 text-[13px]">
                <span className="flex-1">{step.name}</span>
                <span className="text-faint">{(step.durationMs / 1000).toFixed(1)}s</span>
                <Badge tone={statusTone(step.status.toUpperCase())}>{step.status}</Badge>
              </summary>
              <pre className="mt-2 max-h-72 overflow-auto whitespace-pre-wrap rounded-lg bg-code p-3 text-[11px] leading-5 text-code-foreground">
                {output
                  ? (output[step.name] ?? "The output could not be loaded.")
                  : "Loading…"}
              </pre>
            </details>
          ))}
        </div>
        {verification?.status === "BLOCKED" && verification.output ? (
          <p className="mt-3 whitespace-pre-wrap text-[13px] text-warning">
            {verification.output}
          </p>
        ) : null}
      </Section>
      {criteria.length > 0 ? (
        <Section title="What must work">
          <CriteriaList criteria={criteria} />
        </Section>
      ) : null}
      <Section title="For debugging">
        <dl className="space-y-1.5 text-[12px]">
          {ids.map(([label, value]) => (
            <div key={label} className="flex justify-between gap-4">
              <dt className="shrink-0 text-muted">{label}</dt>
              <dd className="break-all text-right font-mono">{value ?? "none"}</dd>
            </div>
          ))}
        </dl>
      </Section>
    </>
  );
}

export function DetailsPane({
  projectId,
  tab,
  onTab,
  version,
  verification,
  criteria,
  status,
  checkDisabled,
  onCheck,
  onRequestChange,
}: {
  projectId: string;
  tab: DetailsTab;
  onTab: (tab: DetailsTab) => void;
  version: string;
  verification: Verification | null;
  criteria: Criterion[];
  status: ProjectStatus;
  checkDisabled: boolean;
  onCheck: () => void;
  onRequestChange: (prompt: string) => void;
}) {
  return (
    <div className="h-full overflow-y-auto p-4">
      <div role="tablist" aria-label="Details" className="mb-4 flex gap-1">
        {TABS.map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={tab === item.id}
            onClick={() => onTab(item.id)}
            className={cn(
              "rounded-full px-3.5 py-1.5 text-[13px]",
              tab === item.id ? "bg-active text-ink" : "text-muted hover:text-ink",
            )}
          >
            {item.label}
          </button>
        ))}
      </div>
      <div className="space-y-4">
        {tab === "deploy" ? (
          <DeployPanel projectId={projectId} onRequestChange={onRequestChange} />
        ) : null}
        {tab === "github" ? <GitHubPanel projectId={projectId} /> : null}
        {tab === "documents" ? <Documents projectId={projectId} version={version} /> : null}
        {tab === "checks" ? (
          <Checks
            projectId={projectId}
            verification={verification}
            criteria={criteria}
            status={status}
            disabled={checkDisabled}
            onCheck={onCheck}
          />
        ) : null}
      </div>
    </div>
  );
}
