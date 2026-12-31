"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { cn } from "@/components/ui";

export interface ListItem {
  id: string;
  label: string;
  hint?: string;
  /** What stands on the right: a switch, a tick, a word. */
  end?: ReactNode;
}

/**
 * The list above the chat box. The field keeps the focus and moves the
 * highlight, so this only draws it.
 */
export function CommandList({
  id,
  label,
  items,
  active,
  onActive,
  onChoose,
}: {
  id: string;
  label: string;
  items: ListItem[];
  active: number;
  onActive: (index: number) => void;
  onChoose: (index: number) => void;
}) {
  const list = useRef<HTMLUListElement>(null);
  useEffect(() => {
    list.current?.children[active]?.scrollIntoView({ block: "nearest" });
  }, [active]);

  return (
    <ul ref={list} id={id} role="listbox" aria-label={label} className="max-h-72 overflow-y-auto">
      {items.map((item, index) => (
        <li
          key={item.id}
          id={`${id}-${index}`}
          role="option"
          aria-selected={index === active}
          onPointerMove={() => onActive(index)}
          // Before the field loses its focus.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onChoose(index)}
          className={cn(
            "flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-[13px]",
            index === active && "bg-hover",
          )}
        >
          <span className="shrink-0 font-medium text-ink">{item.label}</span>
          <span className="min-w-0 flex-1 truncate text-muted">{item.hint}</span>
          {item.end}
        </li>
      ))}
    </ul>
  );
}

export const POPOVER =
  "absolute inset-x-0 z-30 rounded-2xl border border-line bg-canvas p-1.5 text-left shadow-[var(--shadow-popover)]";

/** Moves a highlight with the arrow keys, around the ends. */
export function moveBy(key: string, active: number, count: number): number | null {
  if (count === 0) return null;
  if (key === "ArrowDown") return (active + 1) % count;
  if (key === "ArrowUp") return (active - 1 + count) % count;
  return null;
}
