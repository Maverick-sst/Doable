"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { CommandList, moveBy, POPOVER } from "./commands/list";
import { commandWithText, matchCommands, type Command } from "./commands/match";
import { CommandPanel, type PanelName } from "./commands/panels";
import { useSkills } from "./commands/use-extensions";
import { ArrowUpIcon, PauseIcon, StopIcon } from "./icons";
import { cn } from "./ui";

export type Mode = "plan" | "build";

const MODES = {
  plan: { label: "Plan first", hint: "You approve the plan before anything is built" },
  build: { label: "Build", hint: "The build starts as soon as the plan is ready" },
} as const;

const PANELS = [
  { name: "compare", hint: "Try a second model side by side", aliases: ["versus"] },
  { name: "model", hint: "Switch the model", aliases: ["models"] },
  { name: "plugins", hint: "Connect tools to your agents", aliases: ["mcp", "mcps", "connect"] },
  { name: "skills", hint: "Turn skills on or off" },
] as const;

const NO_COMMANDS: Command[] = [];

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
  commands = NO_COMMANDS,
  model = null,
  onModel,
  onCompare,
  menuBelow = false,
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
  /** What "/" offers here, besides models, plug-ins and skills. */
  commands?: Command[];
  /** The model picked for this project; null follows the configuration. */
  model?: string | null;
  onModel?: (id: string) => void;
  /** Present when this can also be done by a second model. */
  onCompare?: (id: string) => void;
  menuBelow?: boolean;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const configured = useModelName();
  const skills = useSkills().data?.skills;
  const [panel, setPanel] = useState<PanelName | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const canSend = !disabled && !busy && value.trim().length > 0;

  const all = useMemo<Command[]>(() => {
    const own: Command[] = [
      ...PANELS.filter(
        ({ name }) => (name !== "model" || onModel) && (name !== "compare" || onCompare),
      ).map((item) => ({
        name: item.name,
        hint: item.hint,
        aliases: "aliases" in item ? [...item.aliases] : undefined,
        run: () => setPanel(item.name),
      })),
      ...commands,
    ];
    const names = new Set(own.map((command) => command.name));
    return [
      ...own,
      ...(skills ?? [])
        .filter((skill) => skill.enabled && !names.has(skill.name))
        .map((skill) => ({ name: skill.name, hint: skill.description, skill: true })),
    ];
  }, [commands, onCompare, onModel, skills]);
  const matches = dismissed ? [] : (matchCommands(value, all) ?? []);
  const at = Math.min(active, Math.max(0, matches.length - 1));
  const side = menuBelow ? "top-full mt-2" : "bottom-full mb-2";

  const closePanel = useCallback((): void => {
    setPanel(null);
    field.current?.focus();
  }, []);

  function choose(command: Command | undefined): void {
    if (!command) return;
    if (command.run) {
      onChange("");
      command.run();
    } else {
      onChange(`/${command.name} `);
    }
  }

  function submit(): void {
    const called = commandWithText(value, all);
    if (called) {
      onChange("");
      called.command.withText?.(called.text);
    } else if (canSend) {
      onSubmit();
    }
  }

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
        submit();
      }}
      className="composer-frame relative rounded-[20px] p-[3px]"
    >
      {panel ? (
        <CommandPanel
          name={panel}
          model={model}
          onModel={onModel}
          onCompare={onCompare}
          onClose={closePanel}
          className={side}
        />
      ) : matches.length > 0 ? (
        <div className={cn(POPOVER, side)}>
          <CommandList
            id="commands"
            label="Commands"
            items={matches.map((command) => ({
              id: command.name,
              label: `/${command.name}`,
              hint: command.hint,
              end: command.skill ? <span className="text-[11.5px] text-faint">Skill</span> : null,
            }))}
            active={at}
            onActive={setActive}
            onChoose={(index) => choose(matches[index])}
          />
        </div>
      ) : null}
      <div className="rounded-[17px] bg-canvas p-3">
        <textarea
          ref={field}
          value={value}
          rows={rows}
          aria-label={label}
          placeholder={placeholder}
          aria-autocomplete="list"
          aria-controls={matches.length ? "commands" : undefined}
          aria-activedescendant={matches.length ? `commands-${at}` : undefined}
          onChange={(event) => {
            onChange(event.target.value);
            setActive(0);
            setDismissed(false);
          }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            const next = moveBy(event.key, at, matches.length);
            if (next !== null) {
              event.preventDefault();
              setActive(next);
              return;
            }
            if (matches.length > 0 && event.key === "Escape") {
              setDismissed(true);
              return;
            }
            if (matches.length > 0 && (event.key === "Tab" || event.key === "Enter")) {
              event.preventDefault();
              choose(matches[at]);
              return;
            }
            if (event.key === "Enter" && !event.shiftKey) {
              event.preventDefault();
              submit();
            }
          }}
          className="block w-full resize-none bg-transparent px-1 text-[15px] leading-6 text-ink outline-none placeholder:text-faint"
        />
        <div className="mt-2 flex items-center gap-1.5">
          {extras}
          {onModel ? (
            <button
              type="button"
              title="Switch the model"
              // Closing on an outside press comes first, so this one only opens.
              onClick={() => setPanel("model")}
              className="min-w-0 truncate rounded-lg px-1.5 py-1 text-[12.5px] text-muted hover:text-ink"
            >
              {model?.slice(model.indexOf(":") + 1) ?? configured ?? "…"}
            </button>
          ) : null}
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
