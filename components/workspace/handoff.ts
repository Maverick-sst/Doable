import type { Mode } from "@/components/composer";

/** The first prompt, carried from Home to the project page that sends it. */
export interface FirstPrompt {
  prompt: string;
  mode: Mode;
}

const key = (projectId: string): string => `doable:first:${projectId}`;

export function leaveFirstPrompt(projectId: string, first: FirstPrompt): void {
  window.sessionStorage.setItem(key(projectId), JSON.stringify(first));
}

/** Returns it once: a reload must not send the prompt again. */
export function takeFirstPrompt(projectId: string): FirstPrompt | null {
  const stored = window.sessionStorage.getItem(key(projectId));
  if (!stored) return null;
  window.sessionStorage.removeItem(key(projectId));
  return JSON.parse(stored) as FirstPrompt;
}

const LEAD_IN =
  /^(please\s+)?((can|could) you\s+)?(i (want|need)|(build|create|make|design|develop)( me)?)\s+((to build|to make)\s+)?((an?|the|my)\s+)?/i;
/** Words a cut-off name must not end with. */
const DANGLING = /(\s+(a|an|the|with|and|or|for|to|of|in|on|that|which|my|where|from|by))+$/i;
const MAX_WORDS = 5;
const MAX_CHARS = 48;

/** "Build me a habit tracker with streaks" becomes "Habit tracker with streaks". */
export function projectNameFrom(prompt: string): string {
  // Skills called in front, as in "/house-style Build …", are not the name.
  const line = prompt.trim().replace(/^(\/[\w-]+\s+)+/, "").split(/[\n.!?:;,]/)[0];
  const words = (line.replace(LEAD_IN, "") || line).split(/\s+/).filter(Boolean);
  const name = words
    .slice(0, MAX_WORDS)
    .join(" ")
    .slice(0, MAX_CHARS)
    .trim()
    .replace(DANGLING, "");
  return name ? name[0].toUpperCase() + name.slice(1) : "New project";
}
