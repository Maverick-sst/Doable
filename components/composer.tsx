"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { ArrowUpIcon, PauseIcon, StopIcon } from "./icons";
import { cn } from "./ui";

export type Mode = "plan" | "build";

const MODES = {
  plan: { label: "Plan first", hint: "You approve the plan before anything is built" },
  build: { label: "Build", hint: "The build starts as soon as the plan is ready" },
} as const;

/** The model that will answer, from the live routing decision. */
function useModelName(): string | null {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/health", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: { routing?: { model: string | null } }) => {
        if (!cancelled) setName(data.routing?.model ?? "No model set up");
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);
  return name;
}

export function Composer({
  value,
  onChange,
  onSubmit,
  onPause,
  onStop,
  label,
  placeholder,
  disabled = false,
  busy = false,
  mode,
  onModeChange,
  rows = 2,
  extras,
}: {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  /** Present while something can be held or stopped. */
  onPause?: () => void;
  onStop?: () => void;
  label: string;
  placeholder: string;
  disabled?: boolean;
  busy?: boolean;
  /** Left out once there is nothing to plan. */
  mode?: Mode;
  onModeChange?: (mode: Mode) => void;
  rows?: number;
  extras?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const model = useModelName();
  const canSend = !disabled && !busy && value.trim().length > 0;

  useEffect(() => {
    const element = field.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight, 260)}px`;
  }, [value]);

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (canSend) onSubmit();
      }}
      className="composer-frame rounded-[20px] p-[3px]"
    >
      <div className="rounded-[17px] bg-canvas p-3">
        <textarea
          ref={field}
          value={value}
          rows={rows}
          aria-label={label}
          placeholder={placeholder}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              if (canSend) onSubmit();
            }
          }}
          className="block w-full resize-none bg-transparent px-1 text-[15px] leading-6 text-ink outline-none placeholder:text-faint disabled:opacity-60"
        />
        <div className="mt-2 flex items-center gap-1.5">
          {extras}
          <Link
            href="/settings"
            title="Model used for new work"
            className="min-w-0 truncate rounded-lg px-1.5 py-1 text-[12.5px] text-muted hover:text-ink"
          >
            {model ?? "…"}
          </Link>
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {mode && onModeChange ? (
              <div role="radiogroup" aria-label="Mode" className="flex rounded-full bg-hover p-0.5">
                {(["plan", "build"] as const).map((item) => (
                  <button
                    key={item}
                    type="button"
                    role="radio"
                    aria-checked={mode === item}
                    title={MODES[item].hint}
                    onClick={() => onModeChange(item)}
                    className={cn(
                      "rounded-full px-2.5 py-1 text-[12px] font-medium",
                      mode === item ? "bg-active text-ink" : "text-faint hover:text-ink",
                    )}
                  >
                    {MODES[item].label}
                  </button>
                ))}
              </div>
            ) : null}
            {(
              [
                ["Pause", onPause, PauseIcon],
                ["Stop", onStop, StopIcon],
              ] as const
            ).map(([name, act, Icon]) =>
              act ? (
                <button
                  key={name}
                  type="button"
                  aria-label={name}
                  title={name}
                  onClick={act}
                  disabled={busy}
                  className="grid size-8 place-items-center rounded-full border border-line text-muted hover:bg-hover hover:text-ink disabled:opacity-50"
                >
                  <Icon />
                </button>
              ) : null,
            )}
            <button
              type="submit"
              aria-label="Send"
              disabled={!canSend}
              className={cn(
                "grid h-8 w-11 place-items-center rounded-full",
                canSend ? "bg-send text-send-ink" : "bg-hover text-faint",
              )}
            >
              <ArrowUpIcon />
            </button>
          </div>
        </div>
      </div>
    </form>
  );
}
