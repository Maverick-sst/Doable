import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Mode } from "@/components/composer";
import { closeTab, openTab } from "@/components/open-tabs";
import { takeFirstPrompt } from "./handoff";
import type { Criterion, ProjectStatus, TimelineItem, Verification } from "./types";

const ACTIVE_POLL_MS = 2_000;
/** A check or a deployment can start from elsewhere, such as another tab. */
const IDLE_POLL_MS = 6_000;
/** Changes are pushed; this only covers a message that got lost. */
const LIVE_POLL_MS = 20_000;
const APPROVAL = "Looks good. Build the approved plan.";

interface Snapshot {
  /** Grows with every reload, for views that load their own data. */
  revision: number;
  name: string;
  model: string | null;
  /** The copy to open the latest comparison with. */
  comparisonId: string | null;
  status: ProjectStatus;
  items: TimelineItem[];
  verification: Verification | null;
  criteria: Criterion[];
}

export interface ProjectState {
  snapshot: Snapshot | null;
  missing: boolean;
  error: string | null;
  /** A request is on its way; nothing else can be sent. */
  busy: boolean;
  /** Text the user just sent that the timeline does not show yet. */
  pending: string | null;
  building: boolean;
  /** Holding, or about to: the agent at work finishes its model call first. */
  paused: boolean;
  checking: boolean;
  deploying: boolean;
  /** The next message still shapes the plan. */
  planning: boolean;
  planReady: boolean;
  canResume: boolean;
  mode: Mode;
  setMode: (mode: Mode) => void;
  send: (text: string) => Promise<boolean>;
  approve: () => Promise<boolean>;
  resume: () => Promise<boolean>;
  stop: () => Promise<boolean>;
  pause: (paused: boolean) => Promise<boolean>;
  check: () => Promise<boolean>;
  /** Shortens what agents read of the conversation. */
  compact: () => Promise<boolean>;
  /** Copies the project; with `compare`, an unbuilt plan is built in both. */
  branch: (model: string | null, compare: boolean) => Promise<string | null>;
  change: (change: { name?: string; model?: string }) => Promise<boolean>;
  refresh: () => Promise<void>;
}

interface ProjectRecord {
  name: string;
  model: string | null;
  branchedFromId: string | null;
  branches: { id: string }[];
}

async function readJson<T>(url: string): Promise<T> {
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw Object.assign(new Error("Request failed"), { status: response.status });
  return (await response.json()) as T;
}

export function useProject(projectId: string): ProjectState {
  const base = `/api/projects/${projectId}`;
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [missing, setMissing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>("plan");
  const [live, setLive] = useState(false);
  const loading = useRef(false);
  const again = useRef(false);
  const reload = useRef<() => Promise<void>>(async () => undefined);

  const refresh = useCallback(async (): Promise<void> => {
    if (loading.current) {
      // Something changed while reading, so what was read may be old.
      again.current = true;
      return;
    }
    loading.current = true;
    try {
      const [project, status, timeline, checks] = await Promise.all([
        readJson<{ project: ProjectRecord }>(base),
        readJson<ProjectStatus>(`${base}/status`),
        readJson<{ items: TimelineItem[] }>(`${base}/timeline`),
        readJson<{ verification: Verification | null; criteria: Criterion[] }>(
          `${base}/verifications`,
        ),
      ]);
      setSnapshot((previous) => ({
        revision: (previous?.revision ?? 0) + 1,
        name: project.project.name,
        model: project.project.model,
        comparisonId:
          project.project.branches[0]?.id ?? (project.project.branchedFromId ? projectId : null),
        status,
        items: timeline.items,
        verification: checks.verification,
        criteria: checks.criteria,
      }));
      openTab({ id: projectId, name: project.project.name });
    } catch (cause) {
      if ((cause as { status?: number }).status === 404) {
        setMissing(true);
        closeTab(projectId);
      } else {
        setError("Doable is not answering. Is the app still running?");
      }
    } finally {
      loading.current = false;
      if (again.current) {
        again.current = false;
        setTimeout(() => void reload.current(), 0);
      }
    }
  }, [base, projectId]);
  useEffect(() => {
    reload.current = refresh;
  }, [refresh]);

  const post = useCallback(
    async <T,>(path: string, body?: unknown, method = "POST"): Promise<T | null> => {
      setBusy(true);
      setError(null);
      try {
        const response = await fetch(path ? `${base}/${path}` : base, {
          method,
          headers: { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const data = (await response.json()) as T & { error?: string };
        if (!response.ok) throw new Error(data.error ?? "That did not work");
        return data;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "That did not work");
        return null;
      } finally {
        await refresh();
        setPending(null);
        setBusy(false);
      }
    },
    [base, refresh],
  );

  const approve = useCallback(async (): Promise<boolean> => {
    setPending(APPROVAL);
    return (await post("chat", { prompt: APPROVAL })) !== null;
  }, [post]);

  const plan = useCallback(
    async (text: string, chosen: Mode): Promise<boolean> => {
      setPending(text);
      const reply = await post<{ discoveryComplete: boolean }>("discovery", {
        prompt: text,
      });
      if (reply?.discoveryComplete && chosen === "build") return approve();
      return reply !== null;
    },
    [approve, post],
  );

  const status = snapshot?.status.status;
  const items = snapshot?.items;
  const openPlan = items?.some((item) => item.kind === "plan" && !item.decided) ?? false;
  const planning = status === "DISCOVERY" || (status === "PENDING" && openPlan);
  const building = status === "IN_PROGRESS";
  const paused = building && snapshot?.status.build?.status === "PAUSED";
  const checking = snapshot?.verification?.status === "RUNNING";
  const deploying =
    items?.some((item) => item.kind === "deploy" && item.status === "RUNNING") ?? false;
  const active = (building && !paused) || checking || deploying || busy;

  useEffect(() => {
    // Deferred so that the effect itself never sets state.
    const first = setTimeout(() => {
      void refresh();
      const handoff = takeFirstPrompt(projectId);
      if (handoff) {
        setMode(handoff.mode);
        void plan(handoff.prompt, handoff.mode);
      }
    }, 0);
    return () => clearTimeout(first);
  }, [plan, projectId, refresh]);

  useEffect(() => {
    if (missing) return;
    const every = live ? LIVE_POLL_MS : active ? ACTIVE_POLL_MS : IDLE_POLL_MS;
    const timer = setInterval(() => void refresh(), every);
    return () => clearInterval(timer);
  }, [active, live, missing, refresh]);

  useEffect(() => {
    if (missing) return;
    let events: EventSource | null = null;
    const close = (): void => {
      events?.close();
      events = null;
      setLive(false);
    };
    // Only while visible: a browser allows few connections to one address, and
    // tabs in the background would use them up.
    const follow = (): void => {
      if (document.visibilityState === "hidden") return close();
      if (events) return;
      events = new EventSource(`${base}/live`);
      events.addEventListener("ready", () => {
        setLive(true);
        void refresh();
      });
      events.addEventListener("changed", () => void refresh());
      // The browser reconnects by itself unless live updates are off.
      events.addEventListener("error", () => setLive(false));
    };
    const first = setTimeout(follow, 0);
    document.addEventListener("visibilitychange", follow);
    return () => {
      clearTimeout(first);
      document.removeEventListener("visibilitychange", follow);
      events?.close();
    };
  }, [base, missing, refresh]);

  const shownPending = useMemo(() => {
    const last = items?.findLast((item) => item.kind === "message" && item.role === "user");
    return pending && !(last?.kind === "message" && last.text === pending) ? pending : null;
  }, [items, pending]);

  return {
    snapshot,
    missing,
    error,
    busy,
    pending: shownPending,
    building,
    paused,
    checking,
    deploying,
    planning,
    planReady: status === "PENDING" && openPlan,
    canResume: status === "FAILED" || status === "INCOMPLETE",
    mode,
    setMode,
    send: async (text) => {
      if (planning) return plan(text, mode);
      setPending(text);
      const reply = building
        ? await post("steer", { text })
        : await post("chat", { prompt: text });
      return reply !== null;
    },
    approve,
    resume: async () => (await post("retry")) !== null,
    stop: async () => (await post("cancel")) !== null,
    pause: async (value) => (await post("pause", { paused: value })) !== null,
    check: async () => (await post("verifications")) !== null,
    compact: async () => (await post("compact")) !== null,
    branch: async (model, compare) =>
      (
        await post<{ projectId: string }>("branch", {
          model,
          buildBoth: compare ? APPROVAL : undefined,
        })
      )?.projectId ?? null,
    change: async (value) => (await post("", value, "PATCH")) !== null,
    refresh,
  };
}
