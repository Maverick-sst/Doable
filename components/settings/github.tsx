"use client";

import { useCallback, useEffect, useState } from "react";
import { Button, Input } from "@/components/ui";
import { Problem, Row, ROWS, Section } from "./section";

interface GitHubState {
  encryptionConfigured: boolean;
  envTokenConfigured: boolean;
  connection: { login: string; tokenLast4: string } | null;
}

const NEW_TOKEN_URL = "https://github.com/settings/tokens/new?scopes=repo&description=Doable";

function hintFor(state: GitHubState | null): string {
  if (!state) return "…";
  if (state.connection) return `${state.connection.login} · token ••••${state.connection.tokenLast4}`;
  if (state.envTokenConfigured) return "Connected through GITHUB_TOKEN";
  if (!state.encryptionConfigured) return "Set APP_ENCRYPTION_KEY to save a token";
  return "Push your apps and let agents read your repositories";
}

export function GitHubSettings() {
  const [state, setState] = useState<GitHubState | null>(null);
  const [token, setToken] = useState("");
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const send = useCallback(async (method: string, body?: unknown): Promise<boolean> => {
    setBusy(true);
    try {
      const request = (how: string, what?: unknown): Promise<Response> =>
        fetch("/api/github/connection", {
          method: how,
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: what === undefined ? undefined : JSON.stringify(what),
        });
      if (method !== "GET") {
        const response = await request(method, body);
        if (!response.ok) {
          const answer = (await response.json().catch(() => ({}))) as { error?: string };
          throw new Error(answer.error ?? "That did not work");
        }
      }
      setState((await (await request("GET")).json()) as GitHubState);
      setError(null);
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "That did not work");
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void send("GET"), 0);
    return () => clearTimeout(first);
  }, [send]);

  return (
    <Section title="GitHub">
      <div className={ROWS}>
        <Row title="GitHub" hint={hintFor(state)}>
          {state?.connection ? (
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => {
                if (window.confirm("Disconnect GitHub?")) void send("DELETE");
              }}
            >
              Disconnect
            </Button>
          ) : state?.encryptionConfigured && !open ? (
            <Button onClick={() => setOpen(true)}>Connect</Button>
          ) : null}
        </Row>
        {open && !state?.connection ? (
          <form
            className="flex flex-wrap items-center gap-2 px-4 py-3"
            onSubmit={(event) => {
              event.preventDefault();
              void send("POST", { token }).then((saved) => {
                if (!saved) return;
                setToken("");
                setOpen(false);
              });
            }}
          >
            <Input
              type="password"
              autoComplete="off"
              aria-label="GitHub token"
              placeholder="Paste a token"
              value={token}
              onChange={(event) => setToken(event.target.value)}
              className="min-w-40 flex-1"
            />
            <a
              href={NEW_TOKEN_URL}
              target="_blank"
              rel="noreferrer"
              className="text-[12.5px] text-brand hover:underline"
            >
              Get one
            </a>
            <Button type="submit" disabled={busy || token.trim().length < 20}>
              Save
            </Button>
          </form>
        ) : null}
      </div>
      <Problem>{error}</Problem>
    </Section>
  );
}
