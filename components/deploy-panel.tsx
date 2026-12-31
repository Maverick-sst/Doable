"use client";

import { useCallback, useEffect, useState } from "react";
import { Badge, Button, Card, CardBody, CardHeader, Spinner } from "@/components/ui";

const POLL_MS = 2_000;
const SHORT_HASH = 10;

type Stage = {
  name: string;
  status: "running" | "passed" | "failed" | "skipped";
  output: string;
  durationMs: number;
};

type Deployment = {
  id: string;
  status: "RUNNING" | "LIVE" | "SUPERSEDED" | "FAILED" | "STOPPED";
  snapshotHash: string;
  url: string | null;
  faultOwner: string | null;
  failureReason: string | null;
  createdAt: string;
  isRestore: boolean;
  stages: Stage[];
};

type Overview = {
  candidate: { snapshotHash: string; blocker: string | null };
  live: Deployment | null;
  deployments: (Deployment & { canRestore: boolean })[];
};

const STATUS = {
  RUNNING: { tone: "warning", label: "Deploying" },
  LIVE: { tone: "success", label: "Live" },
  SUPERSEDED: { tone: "neutral", label: "Replaced" },
  FAILED: { tone: "danger", label: "Failed" },
  STOPPED: { tone: "neutral", label: "Stopped" },
} as const;

const STAGE_TONES = {
  running: "warning",
  passed: "success",
  failed: "danger",
  skipped: "neutral",
} as const;

const FAULT_ADVICE: Record<string, string> = {
  code: "The app itself needs a change.",
  config: "The deployment settings were adjusted, but it still failed.",
  platform: "The app is not the cause. Check this machine, then try again.",
};

export function DeployPanel({
  projectId,
  onRequestChange,
}: {
  projectId: string;
  /** Opens a change request with this text, for faults in the app's code. */
  onRequestChange: (prompt: string) => void;
}) {
  const [overview, setOverview] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch(`/api/projects/${projectId}/deployments`, {
        cache: "no-store",
      });
      if (!response.ok) throw new Error("Could not load deployments");
      setOverview((await response.json()) as Overview);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load deployments");
    }
  }, [projectId]);

  const latest = overview?.deployments[0] ?? null;
  const running = latest?.status === "RUNNING";

  useEffect(() => {
    // Deferred so that the effect itself never sets state.
    const first = setTimeout(() => void load(), 0);
    const timer = running ? setInterval(() => void load(), POLL_MS) : null;
    return () => {
      clearTimeout(first);
      if (timer) clearInterval(timer);
    };
  }, [load, running]);

  async function act(body: Record<string, string>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(`/api/projects/${projectId}/deployments`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const data = (await response.json()) as { error?: string };
      if (!response.ok) throw new Error(data.error ?? "Could not deploy");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not deploy");
    } finally {
      await load();
      setBusy(false);
    }
  }

  if (!overview) {
    return error ? (
      <p className="text-sm text-danger">{error}</p>
    ) : (
      <Spinner label="Loading deployments" />
    );
  }

  const { candidate, live } = overview;
  const isCurrent = live?.snapshotHash === candidate.snapshotHash;

  return (
    <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_380px]">
      <div className="min-w-0 space-y-5">
        <Card>
          <CardHeader
            title="Deploy"
            description="Runs a checked version on this machine at a fixed address. The live version is replaced only once the new one works."
          />
          <CardBody className="space-y-4">
            {live?.url ? (
              <div className="flex flex-wrap items-center justify-between gap-3">
                <a
                  href={live.url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-mono text-sm text-brand hover:underline"
                >
                  {live.url}
                </a>
                <Button
                  variant="secondary"
                  disabled={busy || running}
                  onClick={() => {
                    if (window.confirm("Stop the live app? Its data is kept.")) {
                      void act({ action: "stop" });
                    }
                  }}
                >
                  Stop app
                </Button>
              </div>
            ) : (
              <p className="text-sm text-muted">This app is not live.</p>
            )}
            <div className="flex flex-wrap items-center justify-between gap-3">
              <p className="text-[11.5px] text-muted">
                {candidate.blocker ??
                  (isCurrent
                    ? "The live version is up to date."
                    : `Version ${candidate.snapshotHash.slice(0, SHORT_HASH)} passed verification.`)}
              </p>
              <Button
                disabled={busy || running || isCurrent || candidate.blocker !== null}
                onClick={() =>
                  void act({ action: "deploy", snapshotHash: candidate.snapshotHash })
                }
              >
                Approve & deploy
              </Button>
            </div>
            {error ? <p className="text-xs text-danger">{error}</p> : null}
          </CardBody>
        </Card>

        {latest ? (
          <Card>
            <CardHeader
              title={latest.isRestore ? "Latest restore" : "Latest deployment"}
              action={
                <Badge tone={STATUS[latest.status].tone}>
                  {STATUS[latest.status].label}
                </Badge>
              }
            />
            <CardBody className="space-y-3">
              {latest.failureReason && latest.status === "FAILED" ? (
                <div className="space-y-2">
                  <p className="whitespace-pre-wrap text-xs">{latest.failureReason}</p>
                  <p className="text-[11px] text-muted">
                    {FAULT_ADVICE[latest.faultOwner ?? ""] ?? ""}{" "}
                    {live ? "The previous version is still live." : ""}
                  </p>
                  {latest.faultOwner === "code" ? (
                    <Button
                      variant="secondary"
                      onClick={() =>
                        onRequestChange(
                          `Fix the problem that stopped the deployment:\n${latest.failureReason}`,
                        )
                      }
                    >
                      Request this fix
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <ol className="space-y-2">
                {latest.stages.map((stage, index) => (
                  <li key={`${stage.name}-${index}`}>
                    <details open={stage.status === "failed"}>
                      <summary className="flex cursor-pointer items-center gap-2 text-xs">
                        <span className="font-medium">{stage.name}</span>
                        <Badge tone={STAGE_TONES[stage.status]}>{stage.status}</Badge>
                        <span className="text-[11px] text-faint">
                          {(stage.durationMs / 1000).toFixed(1)}s
                        </span>
                      </summary>
                      {stage.output ? (
                        <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg border border-line bg-code p-3 text-[10.5px] leading-5 text-code-foreground">
                          {stage.output}
                        </pre>
                      ) : null}
                    </details>
                  </li>
                ))}
              </ol>
            </CardBody>
          </Card>
        ) : null}
      </div>

      <Card>
        <CardHeader title="History" description="The last working versions can be restored." />
        <CardBody>
          {overview.deployments.length === 0 ? (
            <p className="text-xs text-muted">No deployments yet.</p>
          ) : (
            <ul className="space-y-3">
              {overview.deployments.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="font-mono text-[11px]">
                      {item.snapshotHash.slice(0, SHORT_HASH)}
                      {item.isRestore ? " (restored)" : ""}
                    </p>
                    <p className="text-[11px] text-faint">
                      {new Date(item.createdAt).toLocaleString()}
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <Badge tone={STATUS[item.status].tone}>{STATUS[item.status].label}</Badge>
                    {item.canRestore ? (
                      <Button
                        variant="secondary"
                        disabled={busy || running}
                        onClick={() => void act({ action: "restore", deploymentId: item.id })}
                      >
                        Restore
                      </Button>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
