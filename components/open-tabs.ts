import { useSyncExternalStore } from "react";

/** Projects open as tabs, remembered in this browser. */
export interface OpenTab {
  id: string;
  name: string;
}

const KEY = "doable:tabs";
const MAX_TABS = 8;
const NONE: OpenTab[] = [];
const listeners = new Set<() => void>();
let raw: string | null = null;
let parsed: OpenTab[] = NONE;

function read(): OpenTab[] {
  const stored = window.localStorage.getItem(KEY);
  // The same text must give the same array, or React renders forever.
  if (stored !== raw) {
    raw = stored;
    try {
      const value: unknown = JSON.parse(stored ?? "[]");
      parsed = Array.isArray(value)
        ? value.filter(
            (tab): tab is OpenTab =>
              typeof tab?.id === "string" && typeof tab?.name === "string",
          )
        : NONE;
    } catch {
      parsed = NONE;
    }
  }
  return parsed;
}

function write(tabs: OpenTab[]): void {
  window.localStorage.setItem(KEY, JSON.stringify(tabs));
  listeners.forEach((listener) => listener());
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

export function useOpenTabs(): OpenTab[] {
  return useSyncExternalStore(subscribe, read, () => NONE);
}

/** Adds the tab, or renames it when it is already open. */
export function openTab(tab: OpenTab): void {
  const tabs = read();
  const current = tabs.find((item) => item.id === tab.id);
  if (current?.name === tab.name) return;
  write(
    current
      ? tabs.map((item) => (item.id === tab.id ? tab : item))
      : [...tabs, tab].slice(-MAX_TABS),
  );
}

export function closeTab(id: string): void {
  write(read().filter((tab) => tab.id !== id));
}
