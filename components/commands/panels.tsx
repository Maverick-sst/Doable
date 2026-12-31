"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { CheckIcon } from "@/components/icons";
import { Spinner, Switch, cn } from "@/components/ui";
import { CommandList, moveBy, POPOVER, type ListItem } from "./list";
import { pluginsOf, switchPlugin, useMcp, useModels, useSkills } from "./use-extensions";

export type PanelName = "model" | "compare" | "plugins" | "skills";

interface PanelItem extends ListItem {
  choose: () => void;
}

/** A searchable list that opens over the chat box. Escape goes back to it. */
function Panel({
  label,
  items,
  error,
  footer,
  className,
  onClose,
}: {
  label: string;
  items: PanelItem[] | null;
  error: string | null;
  footer?: ReactNode;
  className: string;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const words = query.trim().toLowerCase();
  const shown = (items ?? []).filter((item) =>
    `${item.label} ${item.hint ?? ""}`.toLowerCase().includes(words),
  );
  const at = Math.min(active, Math.max(0, shown.length - 1));

  useEffect(() => {
    field.current?.focus();
    const outside = (event: PointerEvent): void => {
      if (!box.current?.contains(event.target as Node)) onClose();
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [onClose]);

  return (
    <div ref={box} role="dialog" aria-label={label} className={cn(POPOVER, className)}>
      <input
        ref={field}
        value={query}
        aria-label={`Search ${label.toLowerCase()}`}
        aria-controls="panel-list"
        aria-activedescendant={shown.length ? `panel-list-${at}` : undefined}
        placeholder={label}
        onChange={(event) => {
          setQuery(event.target.value);
          setActive(0);
        }}
        onKeyDown={(event) => {
          const next = moveBy(event.key, at, shown.length);
          if (next !== null) setActive(next);
          else if (event.key === "Enter") shown[at]?.choose();
          else if (event.key === "Escape") onClose();
          else return;
          event.preventDefault();
        }}
        className="mb-1 w-full border-b border-line bg-transparent px-3 pb-2.5 pt-1.5 text-[13px] text-ink outline-none placeholder:text-faint"
      />
      {error ? (
        <p role="alert" className="px-3 py-2 text-[12.5px] text-danger">
          {error}
        </p>
      ) : null}
      {items ? (
        <CommandList
          id="panel-list"
          label={label}
          items={shown}
          active={at}
          onActive={setActive}
          onChoose={(index) => shown[index]?.choose()}
        />
      ) : error ? null : (
        <div className="px-3 py-2">
          <Spinner label="Looking" />
        </div>
      )}
      {items && shown.length === 0 ? (
        <p className="px-3 py-2 text-[12.5px] text-muted">Nothing here yet</p>
      ) : null}
      {footer ? <div className="px-3 pb-1 pt-2 text-[12px] text-faint">{footer}</div> : null}
    </div>
  );
}

interface PanelProps {
  className: string;
  onClose: () => void;
}

function ModelPanel({
  label,
  model,
  onModel,
  ...panel
}: PanelProps & { label: string; model: string | null; onModel: (id: string) => void }) {
  const { data, error } = useModels();
  const chosen = model ?? data?.current;
  return (
    <Panel
      {...panel}
      label={label}
      error={error}
      items={
        data?.models.map((item) => ({
          id: item.id,
          label: item.name,
          hint: item.local ? "On this machine" : item.provider,
          end: item.id === chosen ? <CheckIcon className="size-4 text-brand" /> : null,
          choose: () => {
            onModel(item.id);
            panel.onClose();
          },
        })) ?? null
      }
    />
  );
}

const SETTINGS_LINK = (
  <Link href="/settings" className="hover:text-ink">
    Add your own in Settings
  </Link>
);

function PluginPanel(panel: PanelProps) {
  const mcp = useMcp();
  return (
    <Panel
      {...panel}
      label="Plug-ins"
      error={mcp.error}
      footer={SETTINGS_LINK}
      items={
        mcp.data
          ? pluginsOf(mcp.data).map((plugin) => ({
              id: plugin.id,
              label: plugin.label,
              hint: plugin.problem ?? plugin.about,
              end: <Switch on={plugin.on} />,
              choose: () => {
                if (!mcp.busy) void switchPlugin(mcp, plugin);
              },
            }))
          : null
      }
    />
  );
}

function SkillPanel(panel: PanelProps) {
  const skills = useSkills();
  return (
    <Panel
      {...panel}
      label="Skills"
      error={skills.error}
      footer={SETTINGS_LINK}
      items={
        skills.data?.skills.map((skill) => ({
          id: skill.name,
          label: skill.name,
          hint: skill.description,
          end: <Switch on={skill.enabled} />,
          choose: () => {
            if (skills.busy) return;
            void skills.send("PATCH", { name: skill.name, enabled: !skill.enabled });
          },
        })) ?? null
      }
    />
  );
}

export function CommandPanel({
  name,
  model,
  onModel,
  onCompare,
  ...panel
}: PanelProps & {
  name: PanelName;
  model: string | null;
  onModel?: (id: string) => void;
  onCompare?: (id: string) => void;
}) {
  if (name === "model" && onModel) {
    return <ModelPanel {...panel} label="Models" model={model} onModel={onModel} />;
  }
  if (name === "compare" && onCompare) {
    return <ModelPanel {...panel} label="Compare with" model={model} onModel={onCompare} />;
  }
  return name === "plugins" ? <PluginPanel {...panel} /> : <SkillPanel {...panel} />;
}
