"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AppShell } from "./app-shell";
import { Composer, type Mode } from "./composer";
import { LayersIcon, PageIcon, TrashIcon } from "./icons";
import { closeTab } from "./open-tabs";
import { cn } from "./ui";
import { leaveFirstPrompt, projectNameFrom } from "./workspace/handoff";

type Project = {
  id: string;
  name: string;
  status: string;
  live: boolean;
  screenshotUrl: string | null;
  updatedAt: string;
};

const KINDS = [
  {
    domain: "FULL_STACK_APPLICATION",
    label: "Web app",
    Icon: LayersIcon,
    placeholder: "A habit tracker with streaks and a weekly view…",
  },
  {
    domain: "LANDING_PAGE",
    label: "Landing page",
    Icon: PageIcon,
    placeholder: "A landing page for a neighbourhood bakery…",
  },
] as const;

const IDEAS = ["Habit tracker", "Expense splitter", "Recipe box", "Reading list"];

const STATUS: Record<string, string> = {
  DISCOVERY: "Planning",
  PENDING: "Plan ready",
  IN_PROGRESS: "Building",
  IDLE: "Built",
  INCOMPLETE: "Paused",
  FAILED: "Stopped",
};

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
];

function ago(value: string): string {
  const seconds = Math.round((new Date(value).getTime() - Date.now()) / 1000);
  const format = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  for (const [unit, size] of UNITS) {
    if (Math.abs(seconds) >= size) return format.format(Math.round(seconds / size), unit);
  }
  return "just now";
}

export function Home() {
  const router = useRouter();
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [kind, setKind] = useState<(typeof KINDS)[number]>(KINDS[0]);
  const [mode, setMode] = useState<Mode>("plan");
  const [prompt, setPrompt] = useState("");
  const [model, setModel] = useState<string | null>(null);
  const [liveOnly, setLiveOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    try {
      const response = await fetch("/api/projects", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setProjects(((await response.json()) as { projects: Project[] }).projects);
    } catch {
      setProjects([]);
      setError("Your projects could not be loaded. Is the database running?");
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void load(), 0);
    return () => clearTimeout(first);
  }, [load]);

  async function create(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: projectNameFrom(prompt), domain: kind.domain, model }),
      });
      const data = (await response.json()) as { projectId?: string; error?: string };
      if (!response.ok || !data.projectId) throw new Error(data.error);
      leaveFirstPrompt(data.projectId, { prompt: prompt.trim(), mode });
      router.push(`/projects/${data.projectId}`);
    } catch (cause) {
      setError((cause instanceof Error && cause.message) || "Could not create the project");
      setBusy(false);
    }
  }

  async function remove(project: Project): Promise<void> {
    if (!window.confirm(`Delete “${project.name}”? This removes its history.`)) return;
    const response = await fetch(`/api/projects/${project.id}`, { method: "DELETE" });
    if (!response.ok) {
      setError("Could not delete the project");
      return;
    }
    closeTab(project.id);
    setProjects((current) => current?.filter((item) => item.id !== project.id) ?? null);
  }

  const live = projects?.filter((project) => project.live) ?? [];
  const shown = liveOnly ? live : (projects ?? []);

  return (
    <AppShell>
      <div className="h-full overflow-y-auto">
        <div className="sky px-4 pb-28 pt-[13vh]">
          <div className="mx-auto w-full max-w-[760px]">
            <h1 className="sky-title text-center text-[34px] font-medium leading-tight tracking-[-0.04em] sm:text-[42px]">
              What will you build today?
            </h1>
            <p className="sky-text mt-3 text-center text-[16px]">
              Describe it. Agents plan, build and test it on your machine.
            </p>

            <div className="mt-10">
              <div
                role="tablist"
                aria-label="Kind of project"
                className="flex gap-1.5 pl-5"
              >
                {KINDS.map((item) => (
                  <button
                    key={item.domain}
                    type="button"
                    role="tab"
                    aria-selected={kind === item}
                    onClick={() => setKind(item)}
                    className={cn(
                      "flex h-9 items-center gap-2 rounded-t-xl px-4 text-[13.5px] font-medium",
                      kind === item
                        ? "bg-canvas text-ink"
                        : "bg-canvas/60 text-muted hover:text-ink",
                    )}
                  >
                    <item.Icon />
                    {item.label}
                  </button>
                ))}
              </div>
              <Composer
                value={prompt}
                onChange={setPrompt}
                onSubmit={() => void create()}
                label="Describe what to build"
                placeholder={kind.placeholder}
                busy={busy}
                mode={mode}
                onModeChange={setMode}
                rows={4}
                model={model}
                onModel={setModel}
                menuBelow
              />
            </div>
            {error ? (
              <p
                role="alert"
                className="mx-auto mt-3 w-fit rounded-xl bg-danger-soft px-3.5 py-2 text-[13px] text-danger"
              >
                {error}
              </p>
            ) : null}
            <div className="mt-4 flex flex-wrap justify-center gap-2">
              {IDEAS.map((idea) => (
                <button
                  key={idea}
                  type="button"
                  onClick={() => setPrompt(`Build me a simple ${idea.toLowerCase()}`)}
                  className="rounded-xl bg-canvas/80 px-3.5 py-2 text-[13px] text-muted hover:text-ink"
                >
                  {idea}
                </button>
              ))}
            </div>
          </div>
        </div>
        {projects && projects.length > 0 ? (
          <section
            aria-label="Projects"
            className="mx-auto w-full max-w-[760px] px-4 pb-20 pt-10"
          >
            <div className="mx-auto flex w-fit rounded-full border border-line bg-canvas p-1">
              {[
                { label: `All (${projects.length})`, value: false },
                { label: `Live (${live.length})`, value: true },
              ].map((filter) => (
                <button
                  key={filter.label}
                  type="button"
                  aria-pressed={liveOnly === filter.value}
                  onClick={() => setLiveOnly(filter.value)}
                  className={cn(
                    "rounded-full px-4 py-1.5 text-[13.5px]",
                    liveOnly === filter.value ? "bg-active text-ink" : "text-muted",
                  )}
                >
                  {filter.label}
                </button>
              ))}
            </div>
            <ul className="mt-6 space-y-2">
              {shown.map((project) => (
                <li
                  key={project.id}
                  className="group flex items-center gap-4 rounded-2xl p-2 hover:bg-hover"
                >
                  <Link
                    href={`/projects/${project.id}`}
                    className="flex min-w-0 flex-1 items-center gap-4"
                  >
                    <span className="grid h-[88px] w-[140px] shrink-0 place-items-center overflow-hidden rounded-xl border border-line bg-canvas">
                      {project.screenshotUrl ? (
                        // eslint-disable-next-line @next/next/no-img-element -- local evidence
                        <img
                          src={project.screenshotUrl}
                          alt=""
                          className="size-full object-cover object-top"
                        />
                      ) : (
                        <LayersIcon className="size-6 text-faint" />
                      )}
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate text-[15px] font-medium">
                        {project.name}
                      </span>
                      <span className="mt-1 block text-[13px] text-faint">
                        {STATUS[project.status] ?? project.status}
                        {project.live ? " · Live" : ""} · {ago(project.updatedAt)}
                      </span>
                    </span>
                  </Link>
                  <button
                    type="button"
                    aria-label={`Delete ${project.name}`}
                    onClick={() => void remove(project)}
                    className="grid size-9 place-items-center rounded-full text-faint hover:bg-active hover:text-danger sm:opacity-0 sm:focus-visible:opacity-100 sm:group-hover:opacity-100"
                  >
                    <TrashIcon />
                  </button>
                </li>
              ))}
            </ul>
            {shown.length === 0 ? (
              <p className="mt-8 text-center text-[13.5px] text-faint">
                Nothing is live yet. Open a finished project and press Deploy.
              </p>
            ) : null}
          </section>
        ) : null}
      </div>
    </AppShell>
  );
}
