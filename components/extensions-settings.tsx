"use client";

import { useEffect, useState } from "react";
import type { McpServerStatus } from "@/src/runtime/mcp/tools";
import { Badge, Button, Card, CardBody, CardHeader, Field, Input, Spinner } from "./ui";

interface McpState {
  file: string;
  servers: McpServerStatus[];
}

interface SkillState {
  folder: string;
  skills: { name: string; description: string }[];
}

const TONES = { ready: "success", disabled: "neutral", failed: "danger", invalid: "danger" } as const;

/** Tools that change something stay off until the user names them in the file. */
function toolSummary(server: McpServerStatus): string {
  const on = server.tools.filter((tool) => tool.enabled).length;
  const off = server.tools.length - on;
  return `${on} ${on === 1 ? "tool" : "tools"} on${off > 0 ? `, ${off} off because they can change things` : ""}`;
}

export function McpSettings() {
  const [state, setState] = useState<McpState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ name: "", url: "", token: "" });

  async function send(method: string, body?: unknown): Promise<boolean> {
    setBusy(true);
    try {
      const response = await fetch("/api/mcp", {
        method,
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const data = (await response.json()) as McpState & { error?: string };
      if (!response.ok) throw new Error(data.error ?? "That did not work");
      setState(data);
      setError(null);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not work");
      return false;
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    const first = setTimeout(() => void send("GET"), 0);
    return () => clearTimeout(first);
  }, []);

  return (
    <Card>
      <CardHeader
        title="MCP servers"
        description="Outside tools for the agents that write code. What agents send to them leaves Doable."
      />
      <CardBody className="space-y-3 text-sm">
        {!state && !error ? <Spinner label="Asking the servers" /> : null}
        {error ? (
          <p role="alert" className="text-[12px] text-danger">
            {error}
          </p>
        ) : null}
        {state?.servers.map((server) => (
          <div key={server.name} className="rounded-lg border border-line p-3 text-[12.5px]">
            <div className="flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate font-medium">{server.name}</span>
              <Badge tone={TONES[server.state]}>{server.state}</Badge>
            </div>
            <p className="mt-1 text-muted">{server.error ?? toolSummary(server)}</p>
            {server.state !== "invalid" ? (
              <div className="mt-2 flex gap-3">
                <button
                  type="button"
                  disabled={busy}
                  className="text-brand hover:underline disabled:opacity-50"
                  onClick={() =>
                    void send("PATCH", {
                      name: server.name,
                      disabled: server.state !== "disabled",
                    })
                  }
                >
                  {server.state === "disabled" ? "Turn on" : "Turn off"}
                </button>
                <button
                  type="button"
                  disabled={busy}
                  className="text-muted hover:text-danger disabled:opacity-50"
                  onClick={() => {
                    if (window.confirm(`Remove ${server.name}?`)) {
                      void send("DELETE", { name: server.name });
                    }
                  }}
                >
                  Remove
                </button>
              </div>
            ) : null}
          </div>
        ))}
        {state ? (
          <>
            <form
              className="space-y-2"
              onSubmit={(event) => {
                event.preventDefault();
                void send("POST", { ...draft, token: draft.token || undefined }).then((saved) => {
                  if (saved) setDraft({ name: "", url: "", token: "" });
                });
              }}
            >
              <div className="grid gap-2 sm:grid-cols-[1fr_2fr]">
                <Field label="Name">
                  <Input
                    required
                    value={draft.name}
                    onChange={(event) => setDraft({ ...draft, name: event.target.value })}
                    placeholder="docs"
                  />
                </Field>
                <Field label="Address">
                  <Input
                    required
                    type="url"
                    value={draft.url}
                    onChange={(event) => setDraft({ ...draft, url: event.target.value })}
                    placeholder="https://example.com/mcp"
                  />
                </Field>
              </div>
              <Field label="Token, if it needs one">
                <Input
                  type="password"
                  autoComplete="off"
                  value={draft.token}
                  onChange={(event) => setDraft({ ...draft, token: event.target.value })}
                />
              </Field>
              <Button type="submit" disabled={busy}>
                Add server
              </Button>
            </form>
            <p className="break-words text-[11.5px] leading-5 text-faint">
              Servers that run as a command, and tools that change things, are set in{" "}
              <code>{state.file}</code>.
            </p>
          </>
        ) : null}
      </CardBody>
    </Card>
  );
}

export function SkillSettings() {
  const [state, setState] = useState<SkillState | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/skills", { cache: "no-store" })
      .then((response) => response.json())
      .then((data: SkillState) => {
        if (!cancelled) setState(data);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <Card>
      <CardHeader
        title="Skills"
        description="Your own instructions for kinds of work. Agents load one when a task calls for it."
      />
      <CardBody className="space-y-3 text-sm">
        {state?.skills.map((skill) => (
          <div key={skill.name} className="text-[12.5px]">
            <p className="font-medium">{skill.name}</p>
            <p className="line-clamp-2 text-muted">{skill.description}</p>
          </div>
        ))}
        {state ? (
          <p className="break-words text-[11.5px] leading-5 text-faint">
            {state.skills.length === 0 ? "None yet. " : ""}Add a folder with a{" "}
            <code>SKILL.md</code> to <code>{state.folder}</code>.
          </p>
        ) : (
          <Spinner label="Looking for skills" />
        )}
      </CardBody>
    </Card>
  );
}
