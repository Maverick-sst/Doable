"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { memo, useCallback, useEffect, useRef, useState } from "react";
import { AppShell } from "@/components/app-shell";
import type { Command } from "@/components/commands/match";
import { Composer } from "@/components/composer";
import {
  ArrowDownIcon,
  CloseIcon,
  CloudIcon,
  CodeIcon,
  DownloadIcon,
  ExternalIcon,
  EyeIcon,
  PanelIcon,
  RefreshIcon,
  SlidersIcon,
  StackIcon,
} from "@/components/icons";
import { Button, EmptyState, Spinner, cn } from "@/components/ui";
import type { DetailsTab } from "./details-pane";
import { GitHubMenu } from "./github-menu";
import { PreviewPane, previewUrl, type PreviewSource } from "./preview-pane";
import { Timeline } from "./timeline";
import { AGENTS } from "./types";
import { useProject, type ProjectState } from "./use-project";

function PaneLoading() {
  return (
    <div className="p-4">
      <Spinner label="Opening" />
    </div>
  );
}

// Loaded when first opened: the graph alone is as large as the rest of the page.
const HoodPane = memo(
  dynamic(() => import("./hood/hood-pane").then((module) => module.HoodPane), {
    loading: PaneLoading,
  }),
);
const CodePane = memo(
  dynamic(() => import("./code-pane").then((module) => module.CodePane), {
    loading: PaneLoading,
  }),
);
const DetailsPane = dynamic(
  () => import("./details-pane").then((module) => module.DetailsPane),
  { loading: PaneLoading },
);

type View = "preview" | "code" | "hood" | "details";

const MIN_CHAT = 340;
const MIN_PANE = 380;
const DEFAULT_CHAT = 480;
const KEY_STEP = 24;
/** Closer to the end than this counts as following along. */
const FOLLOW_PX = 120;

const ICON_BUTTON =
  "grid size-8 shrink-0 place-items-center rounded-lg text-muted hover:bg-hover hover:text-ink";

/** One line above the composer: what is going on, or what is needed. */
function stripText(project: ProjectState): string | null {
  const running = project.snapshot?.items.findLast(
    (item) => item.kind === "agent" && item.status === "RUNNING",
  );
  if (project.paused) return running ? "Pausing after this step…" : null;
  if (running?.kind === "agent") {
    return `${AGENTS[running.agent]?.doing ?? "Working"}…`;
  }
  if (project.building) return "Starting the build…";
  if (project.checking) return "Checking the app. You can ask for changes after that.";
  if (project.deploying) return "Deploying…";
  return null;
}

function placeholder(project: ProjectState): string {
  if (project.planReady) return "Say what should be different about the plan";
  if (project.planning) return "Answer, or add what matters to you";
  if (project.canResume) return "Resume the build to continue";
  if (project.paused) return "Say what should be different, then continue";
  if (project.building) return "Add something while it works";
  return "Describe a change";
}

export function Workspace({ projectId }: { projectId: string }) {
  const project = useProject(projectId);
  const router = useRouter();
  const [text, setText] = useState("");
  const [view, setView] = useState<View | null>(null);
  const [details, setDetails] = useState<DetailsTab>("deploy");
  const [source, setSource] = useState<PreviewSource>("preview");
  const [reloadKey, setReloadKey] = useState(0);
  const [chatWidth, setChatWidth] = useState(DEFAULT_CHAT);
  const [now, setNow] = useState(0);
  const [following, setFollowing] = useState(true);
  const chat = useRef<HTMLDivElement>(null);
  const composer = useRef<HTMLDivElement>(null);
  const frame = useRef<HTMLDivElement>(null);

  const { snapshot } = project;
  const started = snapshot?.status.build !== null && snapshot !== null;

  // The pane opens by itself once there is something to watch.
  const [opened, setOpened] = useState(false);
  if (started && !opened) {
    setOpened(true);
    setView("preview");
  }

  useEffect(() => {
    const tick = (): void => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const timer = setInterval(tick, 30_000);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, []);

  const items = snapshot?.items;
  useEffect(() => {
    if (following) chat.current?.scrollTo({ top: chat.current.scrollHeight });
  }, [following, items, project.pending, project.busy, view]);

  const { approve } = project;
  const approvePlan = useCallback(() => void approve(), [approve]);
  const focusComposer = useCallback(() => {
    composer.current?.querySelector("textarea")?.focus();
  }, []);
  const showDetails = useCallback((tab: DetailsTab) => {
    setDetails(tab);
    setView("details");
  }, []);
  const openDeploy = useCallback(() => showDetails("deploy"), [showDetails]);

  if (project.missing) {
    return (
      <AppShell padded>
        <EmptyState
          title="This project does not exist"
          description="It may have been deleted."
          action={
            <Link href="/" className="text-[13px] text-brand hover:underline">
              Back to Home
            </Link>
          }
        />
      </AppShell>
    );
  }

  async function submit(): Promise<void> {
    const sent = text.trim();
    setText("");
    setFollowing(true);
    // A failed message goes back into the box instead of being lost.
    if (!(await project.send(sent))) setText((current) => current || sent);
  }

  function resize(width: number): void {
    const total = frame.current?.clientWidth ?? 0;
    setChatWidth(Math.max(MIN_CHAT, Math.min(width, total - MIN_PANE)));
  }

  function stop(): void {
    if (window.confirm("Stop the build?")) void project.stop();
  }

  async function branch(model: string | null, compare: boolean): Promise<void> {
    const id = await project.branch(model, compare);
    if (id) router.push(compare ? `/compare/${id}` : `/projects/${id}`);
  }

  const strip = stripText(project);
  const url = previewUrl(source, snapshot?.verification ?? null, snapshot?.items ?? [], now);
  const working = project.building || project.checking || project.deploying;
  // Agents write files as they go, so the file list follows their steps.
  const steps = items?.reduce(
    (count, item) => count + (item.kind === "agent" ? item.stepCount + 1 : 1),
    0,
  );
  const version = `${steps ?? 0}-${snapshot?.status.status ?? ""}`;

  // A plan or a finished app can be copied; work in progress cannot.
  const canBranch = project.planReady || (snapshot?.status.status === "IDLE" && !working);
  const comparisonId = snapshot?.comparisonId;

  // Only what makes sense right now is offered.
  const commands: Command[] = [
    ...(project.planReady
      ? [{ name: "build", hint: "Build this plan", run: () => void project.approve() }]
      : []),
    ...(project.building && !project.paused
      ? [{ name: "pause", hint: "Hold the build", run: () => void project.pause(true) }]
      : []),
    ...(project.paused
      ? [{ name: "continue", hint: "Go on building", run: () => void project.pause(false) }]
      : []),
    ...(project.canResume
      ? [{ name: "resume", hint: "Go on from where it stopped", run: () => void project.resume() }]
      : []),
    ...(project.building
      ? [{ name: "stop", hint: "End the build", aliases: ["cancel"], run: stop }]
      : []),
    ...(snapshot?.status.built && !working
      ? [
          {
            name: "check",
            hint: "Run the app and test it",
            aliases: ["test", "verify"],
            run: () => void project.check(),
          },
          {
            name: "compact",
            hint: "Shorten the conversation for your agents",
            aliases: ["summarize"],
            run: () => void project.compact(),
          },
        ]
      : []),
    ...(started
      ? [
          { name: "preview", hint: "Show your app", run: () => setView("preview") },
          { name: "code", hint: "Show the files", aliases: ["files"], run: () => setView("code") },
          {
            name: "agents",
            hint: "See every agent at work",
            aliases: ["hood", "graph"],
            run: () => setView("hood"),
          },
          {
            name: "deploy",
            hint: "Put your app live",
            aliases: ["publish"],
            run: () => showDetails("deploy"),
          },
          { name: "github", hint: "Push to GitHub", run: () => showDetails("github") },
          {
            name: "download",
            hint: "Save as ZIP",
            aliases: ["export", "zip"],
            run: () => window.location.assign(`/api/projects/${projectId}/export`),
          },
        ]
      : []),
    ...(comparisonId
      ? [
          {
            name: "results",
            hint: "Open the latest comparison",
            run: () => router.push(`/compare/${comparisonId}`),
          },
        ]
      : []),
    ...(canBranch
      ? [
          {
            name: "fork",
            hint: "Copy this project to try something else",
            aliases: ["copy", "branch"],
            run: () => void branch(null, false),
          },
        ]
      : []),
    {
      name: "rename",
      hint: "Give the project a new name",
      withText: (name) => void project.change({ name: name.slice(0, 120) }),
    },
    { name: "new", hint: "Start another project", run: () => router.push("/") },
    { name: "settings", hint: "Open Settings", run: () => router.push("/settings") },
  ];

  const chatColumn = (
    <section
      aria-label="Conversation"
      className={cn(
        "flex min-h-0 min-w-0 flex-col",
        view ? "max-lg:hidden lg:w-[var(--chat)] lg:shrink-0" : "flex-1",
      )}
      style={{ ["--chat" as string]: `${chatWidth}px` }}
    >
      <div className="relative min-h-0 flex-1">
        <div
          ref={chat}
          onScroll={(event) => {
            const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
            setFollowing(scrollHeight - scrollTop - clientHeight < FOLLOW_PX);
          }}
          className="h-full overflow-y-auto px-4 py-6"
        >
          <div className="mx-auto max-w-[760px]">
            {snapshot ? (
              <Timeline
                projectId={projectId}
                items={snapshot.items}
                pending={project.pending}
                thinking={project.busy && project.planning}
                criteria={snapshot.criteria}
                planReady={project.planReady}
                busy={project.busy}
                onApprove={approvePlan}
                onRevise={focusComposer}
                onOpenDeploy={openDeploy}
              />
            ) : (
              <Spinner label="Opening the project" />
            )}
          </div>
        </div>
        {!following ? (
          <button
            type="button"
            aria-label="Go to the latest"
            onClick={() => setFollowing(true)}
            className="absolute bottom-3 left-1/2 grid size-8 -translate-x-1/2 place-items-center rounded-full bg-accent text-accent-foreground shadow-lg"
          >
            <ArrowDownIcon />
          </button>
        ) : null}
      </div>
      <div ref={composer} className="mx-auto w-full max-w-[792px] px-3 pb-3">
        {project.error ? (
          <p role="alert" className="mb-2 rounded-xl bg-danger-soft px-3.5 py-2 text-[13px] text-danger">
            {project.error}
          </p>
        ) : null}
        {project.canResume ? (
          <div className="mb-2 flex items-center gap-3 rounded-xl bg-warning-soft px-3.5 py-2 text-[13px] text-warning">
            <span className="min-w-0 flex-1">
              {snapshot?.status.status === "INCOMPLETE"
                ? "The build paused before it was finished. Its files are kept."
                : "The build stopped. It can continue from the step that failed."}
            </span>
            <Button disabled={project.busy} onClick={() => void project.resume()}>
              Resume
            </Button>
          </div>
        ) : null}
        {project.paused ? (
          <div className="mb-2 flex items-center gap-3 rounded-xl bg-hover px-3.5 py-2 text-[13px] text-muted">
            <span className="min-w-0 flex-1">The build is paused. Nothing is lost.</span>
            <Button disabled={project.busy} onClick={() => void project.pause(false)}>
              Continue
            </Button>
          </div>
        ) : null}
        {strip ? (
          <p aria-live="polite" className="mb-1.5 flex items-center gap-2 px-3 text-[13px] text-muted">
            <span className="size-1.5 animate-pulse rounded-full bg-brand" />
            {strip}
          </p>
        ) : null}
        <Composer
          value={text}
          onChange={setText}
          onSubmit={() => void submit()}
          onPause={
            project.building && !project.paused
              ? () => void project.pause(true)
              : undefined
          }
          onStop={project.building ? stop : undefined}
          label="Message the agents"
          placeholder={placeholder(project)}
          disabled={!snapshot || (working && !project.building) || project.canResume}
          busy={project.busy}
          commands={commands}
          model={snapshot?.model ?? null}
          onModel={(model) => void project.change({ model })}
          onCompare={canBranch ? (model) => void branch(model, true) : undefined}
          mode={project.planning ? project.mode : undefined}
          onModeChange={project.setMode}
          extras={
            started ? (
              <a
                href={`/api/projects/${projectId}/export`}
                aria-label="Download as ZIP"
                title="Download as ZIP"
                className={ICON_BUTTON}
              >
                <DownloadIcon />
              </a>
            ) : null
          }
        />
      </div>
    </section>
  );

  return (
    <AppShell>
      <div ref={frame} className="relative flex h-full">
        {chatColumn}
        {view === null ? (
          <div className="absolute right-3 top-3 flex gap-1 rounded-xl border border-line bg-canvas p-1">
            <button
              type="button"
              aria-label="Open preview"
              title="Open preview"
              className={ICON_BUTTON}
              onClick={() => setView("preview")}
            >
              <PanelIcon />
            </button>
          </div>
        ) : (
          <>
            <div
              role="separator"
              aria-label="Resize the conversation"
              aria-orientation="vertical"
              aria-valuenow={Math.round(chatWidth)}
              tabIndex={0}
              onKeyDown={(event) => {
                if (event.key === "ArrowLeft") resize(chatWidth - KEY_STEP);
                if (event.key === "ArrowRight") resize(chatWidth + KEY_STEP);
              }}
              onPointerDown={(event) => event.currentTarget.setPointerCapture(event.pointerId)}
              onPointerMove={(event) => {
                if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                resize(event.clientX - (frame.current?.getBoundingClientRect().left ?? 0));
              }}
              className="w-1.5 shrink-0 cursor-col-resize touch-none border-l border-line hover:bg-active max-lg:hidden"
            />
            <section aria-label="Your app" className="flex min-w-0 flex-1 flex-col">
              <div className="flex h-12 shrink-0 items-center gap-1.5 border-b border-line px-3 max-sm:gap-0.5 max-sm:px-2">
                <div className="flex rounded-lg border border-line p-0.5">
                  {(["preview", "live"] as const).map((item) => {
                    const active = view === "preview" && source === item;
                    return (
                      <button
                        key={item}
                        type="button"
                        aria-label={item}
                        aria-pressed={active}
                        onClick={() => {
                          setSource(item);
                          setView("preview");
                        }}
                        className={cn(
                          "flex h-7 items-center gap-1.5 rounded-md px-2.5 text-[13px] font-medium capitalize",
                          active ? "bg-active text-ink" : "text-muted hover:text-ink",
                        )}
                      >
                        {item === "preview" ? (
                          <EyeIcon className="size-3.5" />
                        ) : (
                          <CloudIcon className="size-3.5" />
                        )}
                        <span className="max-sm:hidden">{item}</span>
                      </button>
                    );
                  })}
                </div>
                {(
                  [
                    ["code", "Code", CodeIcon],
                    ["hood", "Under the hood", StackIcon],
                    ["details", "Details", SlidersIcon],
                  ] as const
                ).map(([id, label, Icon]) => (
                  <button
                    key={id}
                    type="button"
                    aria-label={label}
                    aria-pressed={view === id}
                    title={label}
                    onClick={() => setView(id)}
                    className={cn(ICON_BUTTON, view === id && "bg-active text-ink")}
                  >
                    <Icon />
                  </button>
                ))}
                <span className="flex-1" />
                {view === "preview" && url ? (
                  <>
                    <a
                      href={url}
                      target="_blank"
                      rel="noreferrer"
                      aria-label="Open in a new tab"
                      title="Open in a new tab"
                      className={ICON_BUTTON}
                    >
                      <ExternalIcon />
                    </a>
                    <button
                      type="button"
                      aria-label="Refresh"
                      title="Refresh"
                      className={cn(ICON_BUTTON, "max-sm:hidden")}
                      onClick={() => setReloadKey((key) => key + 1)}
                    >
                      <RefreshIcon />
                    </button>
                  </>
                ) : null}
                <GitHubMenu
                  projectId={projectId}
                  onPush={() => showDetails("github")}
                />
                <Button
                  aria-label="Deploy"
                  className="h-8 px-3.5 text-[13px] max-sm:px-2.5"
                  onClick={openDeploy}
                >
                  <CloudIcon />
                  <span className="max-sm:hidden">Deploy</span>
                </Button>
                <button
                  type="button"
                  aria-label="Close"
                  title="Close"
                  className={ICON_BUTTON}
                  onClick={() => setView(null)}
                >
                  <CloseIcon />
                </button>
              </div>
              <div className="min-h-0 flex-1">
                {view === "preview" ? (
                  <PreviewPane
                    url={url}
                    source={source}
                    reloadKey={reloadKey}
                    items={snapshot?.items ?? []}
                    building={project.building}
                    checking={project.checking}
                    built={snapshot?.status.built ?? false}
                    failed={
                      snapshot?.verification !== null &&
                      snapshot?.verification?.previewUrl === null &&
                      !project.checking
                    }
                    busy={project.busy}
                    onCheck={() => void project.check()}
                    onShowCode={() => setView("code")}
                  />
                ) : null}
                {view === "code" ? <CodePane projectId={projectId} version={version} /> : null}
                {view === "hood" ? (
                  <HoodPane projectId={projectId} version={snapshot?.revision ?? 0} />
                ) : null}
                {view === "details" && snapshot ? (
                  <DetailsPane
                    projectId={projectId}
                    tab={details}
                    onTab={setDetails}
                    version={version}
                    verification={snapshot.verification}
                    criteria={snapshot.criteria}
                    status={snapshot.status}
                    checkDisabled={project.busy || working || !snapshot.status.built}
                    onCheck={() => void project.check()}
                    onRequestChange={(prompt) => {
                      setText(prompt);
                      focusComposer();
                    }}
                  />
                ) : null}
              </div>
            </section>
          </>
        )}
      </div>
    </AppShell>
  );
}
