import { useCallback, useEffect, useState } from "react";
import type { SelectableModel } from "@/src/providers";
import type { McpServerStatus } from "@/src/runtime/mcp/tools";
import type { SkillOverview } from "@/src/runtime/skills";

export interface Resource<T> {
  data: T | null;
  error: string | null;
  busy: boolean;
  /** Sends a change; the answer is the new state. */
  send: (method: string, body: unknown) => Promise<boolean>;
}

function useResource<T>(url: string): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const request = useCallback(
    async (method: string, body?: unknown): Promise<boolean> => {
      setBusy(true);
      try {
        const response = await fetch(url, {
          method,
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: body === undefined ? undefined : JSON.stringify(body),
        });
        const answer = (await response.json()) as T & { error?: string };
        if (!response.ok) throw new Error(answer.error ?? "That did not work");
        setData(answer);
        setError(null);
        return true;
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : "That did not work");
        return false;
      } finally {
        setBusy(false);
      }
    },
    [url],
  );

  useEffect(() => {
    const first = setTimeout(() => void request("GET"), 0);
    return () => clearTimeout(first);
  }, [request]);

  return { data, error, busy, send: request };
}

export interface McpState {
  file: string;
  servers: McpServerStatus[];
  presets: { id: string; label: string; about: string }[];
}

export const useMcp = (): Resource<McpState> => useResource<McpState>("/api/mcp");
export const useSkills = (): Resource<SkillOverview> => useResource<SkillOverview>("/api/skills");
export const useModels = (): Resource<{ current: string | null; models: SelectableModel[] }> =>
  useResource("/api/models");

export interface Plugin {
  id: string;
  label: string;
  about: string;
  on: boolean;
  /** Added before, so that it can be removed. */
  added: boolean;
  problem: string | null;
}

function aboutServer(server: McpServerStatus): string {
  const on = server.tools.filter((tool) => tool.enabled).length;
  const off = server.tools.length - on;
  if (server.state === "disabled") return "Off";
  return `${on} ${on === 1 ? "tool" : "tools"}${off ? `, ${off} need your OK in mcp.json` : ""}`;
}

/** Servers the user added first, then those that take one click. */
export function pluginsOf({ servers, presets }: McpState): Plugin[] {
  const added = servers.map((server) => {
    const preset = presets.find((item) => item.id === server.name);
    return {
      id: server.name,
      label: preset?.label ?? server.name,
      about: preset?.about ?? aboutServer(server),
      on: server.state !== "disabled",
      added: true,
      problem: server.error,
    };
  });
  return [
    ...added,
    ...presets
      .filter((preset) => !servers.some((server) => server.name === preset.id))
      .map((preset) => ({ ...preset, on: false, added: false, problem: null })),
  ];
}

/** One switch for both: the first time it adds the server, later it turns it on or off. */
export function switchPlugin(mcp: Resource<McpState>, plugin: Plugin): Promise<boolean> {
  return plugin.added
    ? mcp.send("PATCH", { name: plugin.id, disabled: plugin.on })
    : mcp.send("POST", { preset: plugin.id });
}
