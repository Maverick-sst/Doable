"use client";

import { useState } from "react";
import { useSkills, type Resource } from "@/components/commands/use-extensions";
import { Button, Field, Input, Spinner, Switch, Textarea } from "@/components/ui";
import type { SkillOverview } from "@/src/runtime/skills";
import { Fold, Problem, Row, ROWS, Section } from "./section";

const EMPTY = { name: "", description: "", instructions: "" };

function WriteSkill({ skills }: { skills: Resource<SkillOverview> }) {
  const [draft, setDraft] = useState(EMPTY);
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        void skills.send("POST", draft).then((saved) => {
          if (saved) setDraft(EMPTY);
        });
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Name">
          <Input
            required
            value={draft.name}
            placeholder="house-style"
            onChange={(event) =>
              setDraft({ ...draft, name: event.target.value.toLowerCase().replace(/\s+/g, "-") })
            }
          />
        </Field>
        <Field label="Use it when">
          <Input
            required
            value={draft.description}
            placeholder="Building any page"
            onChange={(event) => setDraft({ ...draft, description: event.target.value })}
          />
        </Field>
      </div>
      <Field label="What to do">
        <Textarea
          required
          rows={5}
          value={draft.instructions}
          placeholder="Large buttons. Short sentences. No pop-ups."
          onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
        />
      </Field>
      <Button type="submit" disabled={skills.busy} className="h-9">
        Save skill
      </Button>
    </form>
  );
}

export function SkillSettings() {
  const skills = useSkills();
  const { data } = skills;
  return (
    <Section title="Skills" end={skills.busy ? <Spinner /> : null}>
      {data && data.sources.length + data.skills.length > 0 ? (
        <div className={ROWS}>
          {data.sources.map((source) => (
            <Row
              key={source.id}
              title={`Skills from ${source.label}`}
              hint={`${source.count} on this machine`}
            >
              <Switch
                on={source.enabled}
                label={`Skills from ${source.label}`}
                disabled={skills.busy}
                onChange={(enabled) => void skills.send("PATCH", { source: source.id, enabled })}
              />
            </Row>
          ))}
          {data.skills.map((skill) => (
            <Row key={skill.name} title={`/${skill.name}`} hint={skill.description}>
              <Switch
                on={skill.enabled}
                label={skill.name}
                disabled={skills.busy}
                onChange={(enabled) => void skills.send("PATCH", { name: skill.name, enabled })}
              />
            </Row>
          ))}
        </div>
      ) : data ? (
        <p className="text-[13px] text-muted">Teach your agents how you like things done.</p>
      ) : null}
      <Problem>{skills.error}</Problem>
      <Fold label="Write a skill">
        <WriteSkill skills={skills} />
      </Fold>
    </Section>
  );
}
