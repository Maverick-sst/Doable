"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { BrandMark } from "./brand";
import { CloseIcon, GearIcon, HomeIcon, PlusIcon } from "./icons";
import { closeTab, useOpenTabs } from "./open-tabs";
import { cn } from "./ui";

const POLL_MS = 5_000;

const DOTS: Record<string, string> = {
  DISCOVERY: "bg-warning",
  PENDING: "bg-warning",
  IN_PROGRESS: "bg-brand animate-pulse",
  IDLE: "bg-brand",
  INCOMPLETE: "bg-danger",
  FAILED: "bg-danger",
};

/** Status of every project, for the dots on the tabs. */
function useProjectStatuses(enabled: boolean): Record<string, string> {
  const [statuses, setStatuses] = useState<Record<string, string>>({});
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    async function load(): Promise<void> {
      try {
        const response = await fetch("/api/projects", { cache: "no-store" });
        if (!response.ok) return;
        const data = (await response.json()) as {
          projects: { id: string; status: string }[];
        };
        if (!cancelled) {
          setStatuses(Object.fromEntries(data.projects.map((p) => [p.id, p.status])));
        }
      } catch {
        // The dots keep their last colour until the next poll.
      }
    }
    void load();
    const timer = setInterval(() => void load(), POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [enabled]);
  return statuses;
}

const TAB = "flex h-10 items-center gap-2 rounded-t-xl px-3.5 text-[13px] font-medium";

/**
 * The window around every page: tabs on top, one page below. `padded` is for
 * pages that scroll as a document.
 */
export function AppShell({
  children,
  padded = false,
}: {
  children: ReactNode;
  padded?: boolean;
}) {
  const pathname = usePathname();
  const router = useRouter();
  const tabs = useOpenTabs();
  const statuses = useProjectStatuses(tabs.length > 0);

  return (
    <div className="flex h-dvh flex-col bg-rail text-ink">
      <header className="flex h-14 shrink-0 items-end gap-1 border-b border-line bg-raised px-3">
        <Link href="/" aria-label="Doable home" className="mr-2 self-center">
          <BrandMark />
        </Link>
        <nav aria-label="Open projects" className="flex min-w-0 flex-1 items-end gap-1">
          <Link
            href="/"
            aria-current={pathname === "/" ? "page" : undefined}
            className={cn(
              TAB,
              "shrink-0",
              pathname === "/" ? "bg-rail text-ink" : "text-muted hover:text-ink",
            )}
          >
            <HomeIcon />
            <span className="hidden sm:inline">Home</span>
          </Link>
          {tabs.map((tab) => {
            const active = pathname === `/projects/${tab.id}`;
            return (
              <div
                key={tab.id}
                className={cn(
                  TAB,
                  "group min-w-0 max-w-52 pr-2",
                  active ? "bg-rail text-ink" : "text-muted hover:text-ink",
                  !active && "hidden sm:flex",
                )}
              >
                <Link
                  href={`/projects/${tab.id}`}
                  aria-current={active ? "page" : undefined}
                  title={tab.name}
                  className="flex min-w-0 items-center gap-2"
                >
                  <span
                    className={cn(
                      "size-1.5 shrink-0 rounded-full",
                      DOTS[statuses[tab.id]] ?? "bg-faint",
                    )}
                  />
                  <span className="truncate">{tab.name}</span>
                </Link>
                <button
                  type="button"
                  aria-label={`Close ${tab.name}`}
                  onClick={() => {
                    closeTab(tab.id);
                    if (active) router.push("/");
                  }}
                  className="grid size-5 shrink-0 place-items-center rounded-md text-faint hover:bg-active hover:text-ink"
                >
                  <CloseIcon className="size-3" />
                </button>
              </div>
            );
          })}
          <Link
            href="/"
            aria-label="New project"
            className="mb-1 grid size-8 shrink-0 place-items-center rounded-lg text-faint hover:bg-hover hover:text-ink"
          >
            <PlusIcon />
          </Link>
        </nav>
        <Link
          href="/settings"
          aria-label="Settings"
          aria-current={pathname === "/settings" ? "page" : undefined}
          className={cn(
            "grid size-9 shrink-0 place-items-center self-center rounded-full hover:bg-hover hover:text-ink",
            pathname === "/settings" ? "bg-active text-ink" : "text-muted",
          )}
        >
          <GearIcon className="size-[18px]" />
        </Link>
      </header>
      <main className={cn("min-h-0 flex-1", padded && "overflow-y-auto")}>
        {padded ? (
          <div className="mx-auto w-full max-w-[1100px] px-5 py-10">{children}</div>
        ) : (
          children
        )}
      </main>
    </div>
  );
}
