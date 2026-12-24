"use client";

import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { saveTeamAction } from "@/core/teams/actions";
import { TEAM_COLOR_LABELS, TEAM_COLORS, TEAM_ICON_LABELS, TEAM_ICONS, type TeamColor } from "@/core/teams/constants";
import type { TeamOptions, TeamView } from "@/core/teams/service";
import { categoryColor } from "@/ui/charts";
import { FormDialog } from "@/ui/form";
import { Field, Input } from "@/ui/kit";
import { PickList, SitePicker } from "@/ui/pick-list";
import { Segmented } from "@/ui/segmented";
import { TeamIcon } from "@/ui/team";

const choice = "flex size-9 cursor-pointer items-center justify-center rounded-control border border-line-strong bg-surface-2 hover:bg-surface-3 has-checked:border-brand has-checked:bg-surface-3 has-focus-visible:outline-2";

function Fields({ team, options }: { team?: TeamView; options: TeamOptions }) {
  const [color, setColor] = useState<TeamColor>(team?.color ?? "renewals");
  const [scope, setScope] = useState(team?.siteScope ?? "all");
  // Someone who was disabled stays in the list, or saving would quietly take them out.
  const gone = (team?.members ?? []).filter((m) => !options.people.some((p) => p.id === m.id)).map((m) => ({ id: m.id, name: m.name, hint: "Disabled" }));
  return (
    <>
      <Field label="Name"><Input name="name" defaultValue={team?.name} maxLength={60} placeholder="Design team" required /></Field>
      <Field label="Description"><Input name="description" defaultValue={team?.description} maxLength={200} placeholder="What this team takes care of" /></Field>
      <fieldset className="space-y-1">
        <legend className="type-label text-fg-2">Icon</legend>
        <div className="flex flex-wrap gap-2">
          {TEAM_ICONS.map((i) => <label key={i} title={TEAM_ICON_LABELS[i]} className={choice}><input type="radio" name="icon" value={i} defaultChecked={(team?.icon ?? "users") === i} aria-label={TEAM_ICON_LABELS[i]} className="sr-only" /><TeamIcon icon={i} color={color} /></label>)}
        </div>
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="type-label text-fg-2">Color</legend>
        <div className="flex flex-wrap gap-2">
          {TEAM_COLORS.map((c) => <label key={c} title={TEAM_COLOR_LABELS[c]} className={choice}><input type="radio" name="color" value={c} checked={color === c} onChange={() => setColor(c)} aria-label={TEAM_COLOR_LABELS[c]} className="sr-only" /><span aria-hidden style={categoryColor(c)} className="size-3.5 rounded-full bg-current" /></label>)}
        </div>
      </fieldset>
      <fieldset className="space-y-1">
        <legend className="type-label text-fg-2">Members</legend>
        <PickList name="member" items={[...options.people.map((p) => ({ id: p.id, name: p.name, hint: p.name === p.email ? p.role : `${p.email} · ${p.role}` })), ...gone]} chosen={team?.members.map((m) => m.id) ?? []} search="Name or email" none={{ chosen: "Nobody is chosen.", found: "Nobody matches." }} className="max-h-52" />
      </fieldset>
      <fieldset className="space-y-2">
        <legend className="type-label mb-1 text-fg-2">Sites</legend>
        <input type="hidden" name="siteScope" value={scope} />
        <Segmented label="Sites" value={scope} onChange={setScope} options={[{ value: "all", label: "All sites" }, { value: "sites", label: "Only for these sites" }]} />
        {scope === "sites" && <SitePicker sites={options.sites} chosen={team?.siteIds ?? []} className="max-h-52" />}
      </fieldset>
      <Field label="Team's own Telegram group" hint="Optional. Add the bot to the group, then enter its ID. Messages for the team go there once, not to each member.">
        <Input name="telegramChatId" defaultValue={team?.telegramChatId} className="num" placeholder="-100…" />
      </Field>
    </>
  );
}

export const TeamDialog = ({ team, options }: { team?: TeamView; options: TeamOptions }) => (
  <FormDialog
    label={team ? `Edit ${team.name}` : "New team"} icon={team ? <Pencil /> : <Plus />} compact={Boolean(team)} variant="primary"
    title={team ? "Edit team" : "New team"} action={saveTeamAction.bind(null, team?.id ?? null)} submit={team ? "Save team" : "Add team"}
  >
    <Fields team={team} options={options} />
  </FormDialog>
);
