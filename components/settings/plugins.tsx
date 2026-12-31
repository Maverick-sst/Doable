"use client";

import { useState } from "react";
import {
  pluginsOf,
  switchPlugin,
  useMcp,
  type McpState,
  type Plugin,
  type Resource,
} from "@/components/commands/use-extensions";
import { Button, Field, Input, Spinner, Switch } from "@/components/ui";
import { Fold, Problem, Section } from "./section";

function PluginCard({ plugin, mcp }: { plugin: Plugin; mcp: Resource<McpState> }) {
  return (
    <div className="flex flex-col rounded-2xl border border-line bg-canvas p-4">
      <div className="flex items-center gap-3">
        <span
          aria-hidden="true"
          className="grid size-9 shrink-0 place-items-center rounded-xl bg-hover text-[15px] font-semibold text-ink"
        >
          {plugin.label[0].toUpperCase()}
        </span>
        <p className="min-w-0 flex-1 truncate text-[13.5px] font-medium text-ink">
          {plugin.label}
        </p>
        <Switch
          on={plugin.on}
          label={plugin.label}
          disabled={mcp.busy}
          onChange={() => void switchPlugin(mcp, plugin)}
        />
      </div>
      <p className="mt-3 text-[12.5px] leading-5 text-muted">{plugin.about}</p>
      {plugin.problem ? <p className="mt-1 text-[12px] text-danger">{plugin.problem}</p> : null}
      {plugin.added ? (
        <button
          type="button"
          disabled={mcp.busy}
          aria-label={`Remove ${plugin.label}`}
          onClick={() => {
            if (window.confirm(`Remove ${plugin.label}?`)) {
              void mcp.send("DELETE", { name: plugin.id });
            }
          }}
          className="mt-2 w-fit text-[12px] text-faint hover:text-danger"
        >
          Remove
        </button>
      ) : null}
    </div>
  );
}

const EMPTY = { name: "", url: "", token: "" };

function AddServer({ mcp }: { mcp: Resource<McpState> }) {
  const [draft, setDraft] = useState(EMPTY);
  return (
    <form
      className="grid gap-3 sm:grid-cols-2"
      onSubmit={(event) => {
        event.preventDefault();
        void mcp.send("POST", { ...draft, token: draft.token || undefined }).then((saved) => {
          if (saved) setDraft(EMPTY);
        });
      }}
    >
      <Field label="Name">
        <Input
          required
          value={draft.name}
          placeholder="docs"
          onChange={(event) => setDraft({ ...draft, name: event.target.value })}
        />
      </Field>
      <Field label="MCP address">
        <Input
          required
          type="url"
          value={draft.url}
          placeholder="https://example.com/mcp"
          onChange={(event) => setDraft({ ...draft, url: event.target.value })}
        />
      </Field>
      <Field label="Token (optional)">
        <Input
          type="password"
          autoComplete="off"
          value={draft.token}
          onChange={(event) => setDraft({ ...draft, token: event.target.value })}
        />
      </Field>
      <Button type="submit" disabled={mcp.busy} className="h-9 self-end">
        Connect
      </Button>
      <p className="break-all text-[12px] text-faint sm:col-span-2">
        Local commands go in {mcp.data?.file}
      </p>
    </form>
  );
}

export function PluginSettings() {
  const mcp = useMcp();
  return (
    <Section title="Plug-ins" end={mcp.busy ? <Spinner /> : null}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {mcp.data
          ? pluginsOf(mcp.data).map((plugin) => (
              <PluginCard key={plugin.id} plugin={plugin} mcp={mcp} />
            ))
          : null}
      </div>
      <Problem>{mcp.error}</Problem>
      <p className="mt-3 text-[12.5px] text-muted">
        Agents send their questions to the plug-ins you turn on.
      </p>
      <Fold label="Add your own">
        <AddServer mcp={mcp} />
      </Fold>
    </Section>
  );
}
