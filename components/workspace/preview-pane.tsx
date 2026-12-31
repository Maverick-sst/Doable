"use client";

import { useEffect, useState } from "react";
import { DesktopIcon, PhoneIcon } from "@/components/icons";
import { Button, Spinner, cn } from "@/components/ui";
import { ParticleField } from "./particle-field";
import { AGENTS, type TimelineItem, type Verification } from "./types";

/** The worker takes a preview down this long after its check. */
const PREVIEW_TTL_MS = 30 * 60 * 1000;

export type PreviewSource = "preview" | "live";

/** The address to show, or null when nothing is running there. */
export function previewUrl(
  source: PreviewSource,
  verification: Verification | null,
  items: TimelineItem[],
  now: number,
): string | null {
  if (source === "live") {
    const live = items.findLast((item) => item.kind === "deploy" && item.status === "LIVE");
    return live?.kind === "deploy" ? live.url : null;
  }
  if (!verification?.previewUrl || verification.status === "RUNNING") return null;
  const age = now - new Date(verification.updatedAt).getTime();
  return age < PREVIEW_TTL_MS ? verification.previewUrl : null;
}

function Working({ items }: { items: TimelineItem[] }) {
  const active = items.filter((item) => item.kind === "agent" && item.status === "RUNNING");
  return (
    <div className="space-y-3">
      {active.length === 0 ? <Spinner label="Getting ready" /> : null}
      {active.map((item) =>
        item.kind === "agent" ? (
          <div key={item.id} className="flex justify-center">
            <Spinner label={AGENTS[item.agent]?.doing ?? "Working"} />
          </div>
        ) : null,
      )}
    </div>
  );
}

/** Matches the fade of the particle field. */
const DISSOLVE_MS = 1_000;

/** Keeps the particles up for one last moment after the work is done. */
function useDissolve(working: boolean): "on" | "dissolving" | "off" {
  const [state, setState] = useState<"on" | "dissolving" | "off">(working ? "on" : "off");
  if (working && state !== "on") setState("on");
  if (!working && state === "on") setState("dissolving");
  useEffect(() => {
    if (state !== "dissolving") return;
    const timer = setTimeout(() => setState("off"), DISSOLVE_MS);
    return () => clearTimeout(timer);
  }, [state]);
  return state;
}

export function PreviewPane({
  url,
  source,
  reloadKey,
  items,
  building,
  checking,
  built,
  failed,
  busy,
  onCheck,
  onShowCode,
}: {
  url: string | null;
  source: PreviewSource;
  reloadKey: number;
  items: TimelineItem[];
  building: boolean;
  checking: boolean;
  built: boolean;
  /** The last check ended without a running app. */
  failed: boolean;
  busy: boolean;
  onCheck: () => void;
  onShowCode: () => void;
}) {
  const [phone, setPhone] = useState(false);
  // A live app stays usable while a new version is being built.
  const working = (building || checking) && source === "preview";
  const field = useDissolve(working);

  const [title, text] = building
    ? ["Your app is taking shape", "It appears here as soon as it has been checked."]
    : checking
      ? ["Trying your app out", "It is installed, built, tested and used in a browser."]
      : source === "live"
        ? ["Nothing is live yet", "Deploy a checked version to give it a fixed address."]
        : failed
          ? ["The app did not start", "The check in the conversation says why. Ask for a fix, or try again."]
          : built
            ? ["The preview has ended", "Run the check to start your app again."]
            : ["Your app will appear here", "Agree on the plan and the build can start."];

  return (
    <div className="relative flex h-full flex-col overflow-hidden">
      {url && !working ? (
        <>
          <div className={cn("min-h-0 flex-1", phone && "grid place-items-center p-4")}>
            <iframe
              key={`${url}-${reloadKey}`}
              src={url}
              title="Your app"
              // Another port is another origin, so the app cannot reach this page.
              sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-modals"
              className={cn(
                "bg-white",
                phone
                  ? "h-full max-h-[760px] w-[375px] rounded-3xl border-4 border-line-strong"
                  : "size-full",
              )}
            />
          </div>
          <div className="flex shrink-0 items-center justify-center gap-1 border-t border-line py-1.5">
            {[
              { label: "Desktop width", value: false, Icon: DesktopIcon },
              { label: "Phone width", value: true, Icon: PhoneIcon },
            ].map(({ label, value, Icon }) => (
              <button
                key={label}
                type="button"
                aria-label={label}
                aria-pressed={phone === value}
                onClick={() => setPhone(value)}
                className={cn(
                  "grid h-7 w-9 place-items-center rounded-lg",
                  phone === value ? "bg-active text-ink" : "text-faint hover:text-ink",
                )}
              >
                <Icon />
              </button>
            ))}
          </div>
        </>
      ) : null}
      {field === "off" ? null : <ParticleField done={field === "dissolving"} />}
      {!url || working ? (
        <div className="relative grid flex-1 place-items-center p-6 text-center">
          <div className={cn(working && "rounded-3xl bg-rail/85 px-8 py-6 backdrop-blur-sm")}>
            <h2 className="text-[18px] font-medium">{title}</h2>
            <p className="mt-1.5 text-[14px] text-muted">{text}</p>
            <div className="mt-5 space-y-5">
              {working ? <Working items={items} /> : null}
              {building ? (
                <Button
                  variant="secondary"
                  className="h-9 px-4"
                  onClick={onShowCode}
                >
                  Watch the code
                </Button>
              ) : null}
              {!building && !checking && built && source === "preview" ? (
                <Button className="h-9 px-4" disabled={busy} onClick={onCheck}>
                  Run the check
                </Button>
              ) : null}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
