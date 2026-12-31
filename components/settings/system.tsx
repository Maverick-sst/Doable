"use client";

import { useEffect, useState } from "react";
import { ChevronIcon } from "@/components/icons";
import { Badge, cn } from "@/components/ui";
import { Row, ROWS, Section } from "./section";

interface Health {
  database: { ok: boolean; error?: string };
  liveUpdates: "off" | "ready" | "unavailable";
  temporal: { ok: boolean; error?: string; host: string };
  workspaceRoot: string;
  routing: {
    modelId: string | null;
    model: string | null;
    locality: "local" | "remote" | null;
    localOnly: boolean;
    error: string | null;
  };
}

const POLL_MS = 10_000;

function useHealth(): { health: Health | null; failed: boolean } {
  const [health, setHealth] = useState<Health | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let cancelled = false;
    async function load(): Promise<void> {
      try {
        const response = await fetch("/api/health", { cache: "no-store" });
        const data = (await response.json()) as Health;
        if (cancelled) return;
        setHealth(data);
        setFailed(false);
      } catch {
        if (!cancelled) setFailed(true);
      }
    }
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, []);
  return { health, failed };
}

/** The model first; everything else only matters when something is wrong. */
export function SystemSettings() {
  const { health, failed } = useHealth();
  const services = health
    ? [
        { name: "Database", ok: health.database.ok, hint: health.database.error },
        {
          name: "Temporal",
          ok: health.temporal.ok,
          hint: health.temporal.ok ? health.temporal.host : health.temporal.error,
        },
        {
          name: "Live updates",
          ok: health.liveUpdates !== "unavailable",
          hint: health.liveUpdates === "off" ? "Off. Pages refresh by themselves." : undefined,
        },
      ]
    : [];
  const down = services.filter((service) => !service.ok);
  const summary = failed
    ? "Doable does not answer"
    : !health
      ? "Checking…"
      : down.length > 0
        ? `${down.map((service) => service.name).join(" and ")} not running`
        : "Everything is running";
  const good = health !== null && !failed && down.length === 0;

  return (
    <>
      <Section title="Model">
        <div className={ROWS}>
          <Row
            title={health?.routing.model ?? (health ? "No model set up" : "…")}
            hint={
              health?.routing.error
                ? "Set one in .env"
                : "Type /model in a chat to switch it for that project"
            }
          >
            {health?.routing.locality ? (
              <Badge tone={health.routing.locality === "local" ? "success" : "info"}>
                {health.routing.locality === "local" ? "On this machine" : "Online"}
              </Badge>
            ) : null}
          </Row>
        </div>
      </Section>
      <Section title="System">
        <details className={cn(ROWS, "group")} open={down.length > 0 || undefined}>
          <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3 text-[13.5px] font-medium">
            <span
              className={cn(
                "size-2 rounded-full",
                good ? "bg-success" : health || failed ? "bg-danger" : "bg-faint",
              )}
            />
            <span className="flex-1">{summary}</span>
            <ChevronIcon className="size-4 text-faint group-open:rotate-180" />
          </summary>
          {services.map((service) => (
            <Row key={service.name} title={service.name} hint={service.hint}>
              <Badge tone={service.ok ? "success" : "danger"}>
                {service.ok ? "OK" : "Not running"}
              </Badge>
            </Row>
          ))}
          {health ? <Row title="Your files" hint={health.workspaceRoot} /> : null}
          {health?.routing.localOnly ? (
            <Row title="Local models only" hint="No model online is ever used" />
          ) : null}
        </details>
      </Section>
    </>
  );
}
