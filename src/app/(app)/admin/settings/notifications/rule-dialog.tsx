"use client";

import { Pencil, Plus } from "lucide-react";
import { useState } from "react";
import { CATEGORY_LABELS, CHANNEL_LABELS, CHANNELS, SEVERITIES, SEVERITY_LABELS, TICKET_TYPES, TYPE_LABELS, type NewsCategory } from "@/core/notifications/categories";
import { saveOverrideAction, saveRuleAction } from "@/core/notifications/rules/actions";
import type { Kind, RuleOptions, RuleView } from "@/core/notifications/rules/service";
import { FormDialog } from "@/ui/form";
import { Field, Input, Select, Switch } from "@/ui/kit";
import { SitePicker } from "@/ui/pick-list";
import { Segmented } from "@/ui/segmented";
import { RecipientPicker } from "./recipient-picker";

const chip = "type-label inline-flex min-h-8 cursor-pointer items-center rounded-full border border-line-strong px-3 text-muted hover:bg-surface-3 has-checked:border-brand has-checked:bg-surface-2 has-checked:text-fg has-focus-visible:outline-2";
const legend = "type-label mb-1 text-fg-2";

function Fields({ rule, category: fixed, categories, kinds, options }: { rule?: RuleView; category?: NewsCategory; categories: NewsCategory[]; kinds: Kind[]; options: RuleOptions }) {
  const [category, setCategory] = useState<NewsCategory>(rule?.category ?? fixed ?? categories[0]!);
  const [all, setAll] = useState<"all" | "some">(rule?.kinds.length ? "some" : "all");
  const [scope, setScope] = useState(rule?.siteScope ?? "all");
  const [late, setLate] = useState(Boolean(rule?.escalateMinutes));
  const [siteIds] = useState(rule?.siteIds ?? []);
  return (
    <div className="space-y-5">
      <input type="hidden" name="category" value={category} />
      <input type="hidden" name="enabled" value={rule && !rule.enabled ? "off" : "on"} />
      <input type="hidden" name="siteScope" value={scope} />
      {!rule && (
        <>
          <Field label="About"><Select value={category} onChange={(e) => setCategory(e.target.value as NewsCategory)}>{categories.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c].label}</option>)}</Select></Field>
          <Field label="Name" hint="Only for this list."><Input name="name" maxLength={80} placeholder="New tickets for the design team" /></Field>
        </>
      )}
      {rule && !rule.fixed && <Field label="Name"><Input name="name" maxLength={80} defaultValue={rule.name} /></Field>}
      <fieldset className="space-y-2">
        <legend className={legend}>What</legend>
        <Segmented label="What" value={all} onChange={setAll} options={[{ value: "all", label: "Everything" }, { value: "some", label: "Only some" }]} />
        {all === "some" && (
          <div className="flex flex-wrap gap-2">
            {kinds.filter((k) => k.category === category).map((k) => <label key={k.key} className={chip}><input type="checkbox" name="kind" value={k.key} defaultChecked={rule?.kinds.includes(k.key)} className="sr-only" />{k.label}</label>)}
          </div>
        )}
      </fieldset>
      {category === "tickets" && (
        <fieldset>
          <legend className={legend}>Only these ticket types</legend>
          <div className="flex flex-wrap gap-2">
            {TICKET_TYPES.map((t) => <label key={t} className={chip}><input type="checkbox" name="ticketType" value={t} defaultChecked={rule?.ticketTypes.includes(t)} className="sr-only" />{TYPE_LABELS[t]}</label>)}
          </div>
          <p className="type-hint mt-1 text-hint">None chosen: all types.</p>
        </fieldset>
      )}
      <fieldset>
        <legend className={legend}>Who hears about it</legend>
        <RecipientPicker key={category} name="targets" category={category} options={options} initial={rule?.targets ?? []} siteId={scope === "sites" && siteIds.length === 1 ? siteIds[0] : null} />
      </fieldset>
      <fieldset>
        <legend className={legend}>Where</legend>
        <div className="flex flex-wrap gap-2">
          {CHANNELS.map((c) => <label key={c} className={chip}><input type="checkbox" name="channel" value={c} defaultChecked={rule ? rule.channels.includes(c) : c === "in_app"} className="sr-only" />{CHANNEL_LABELS[c]}</label>)}
        </div>
        <p className="type-hint mt-1 text-hint">Telegram goes to the groups, and to each person who connected their own.</p>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="How bad"><Select name="minSeverity" defaultValue={rule?.minSeverity ?? "info"}>{SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_LABELS[s]}</option>)}</Select></Field>
        {category === "renewals" && <Field label="Days before the date" hint="Empty: from the first warning."><Input name="maxDays" type="number" min={1} max={365} defaultValue={rule?.maxDays ?? ""} /></Field>}
      </div>
      <fieldset className="space-y-2">
        <legend className={legend}>Sites</legend>
        <Segmented label="Sites" value={scope} onChange={setScope} options={[{ value: "all", label: "All sites" }, { value: "sites", label: "Only for these sites" }]} />
        {scope === "sites" && <SitePicker sites={options.sites} chosen={siteIds} className="max-h-52" />}
      </fieldset>
      <fieldset className="space-y-3">
        <legend className="sr-only">When nobody is on it</legend>
        <label className="flex items-center gap-3"><Switch name="escalate" checked={late} onChange={(e) => setLate(e.target.checked)} /> <span><span className="type-label block">Tell more people when nobody is on it</span><span className="type-hint text-hint">Only for problems with the button &quot;I&apos;m on it&quot;.</span></span></label>
        {late && (
          <>
            <Field label="After how many minutes"><Input name="escalateMinutes" type="number" min={1} max={10080} defaultValue={rule?.escalateMinutes ?? 30} required /></Field>
            <RecipientPicker key={category} name="escalateTargets" category={category} options={options} initial={rule?.escalateTargets ?? []} />
          </>
        )}
      </fieldset>
    </div>
  );
}

export const RuleDialog = ({ rule, categories, kinds, options }: { rule?: RuleView; categories: NewsCategory[]; kinds: Kind[]; options: RuleOptions }) => (
  <FormDialog
    label={rule ? `Change who hears about ${CATEGORY_LABELS[rule.category].label}` : "New rule"} icon={rule ? <Pencil /> : <Plus />} compact={Boolean(rule)} variant="primary"
    title={rule ? [CATEGORY_LABELS[rule.category].label, rule.name].filter(Boolean).join(": ") : "New rule"} description={rule ? CATEGORY_LABELS[rule.category].hint : "One more way to hear about something. Nobody gets the same news twice."}
    action={saveRuleAction.bind(null, rule?.id ?? null)} submit="Save rule"
  >
    <Fields rule={rule} categories={categories} kinds={kinds} options={options} />
  </FormDialog>
);

function OverrideFields({ categories, options }: { categories: NewsCategory[]; options: RuleOptions }) {
  const [category, setCategory] = useState(categories[0]!);
  const [siteId, setSiteId] = useState("");
  return (
    <>
      <Field label="Site"><Select name="siteId" required value={siteId} onChange={(e) => setSiteId(e.target.value)}><option value="">Choose a site</option>{options.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      <Field label="About"><Select name="category" value={category} onChange={(e) => setCategory(e.target.value as NewsCategory)}>{categories.map((c) => <option key={c} value={c}>{CATEGORY_LABELS[c].label}</option>)}</Select></Field>
      <fieldset>
        <legend className={legend}>Who hears about it</legend>
        <RecipientPicker key={category} name="targets" category={category} options={options} initial={[]} siteId={siteId || null} />
      </fieldset>
    </>
  );
}

export const OverrideDialog = (p: { categories: NewsCategory[]; options: RuleOptions }) => (
  <FormDialog label="Add a site" icon={<Plus />} title="Other people for one site" description="They replace the people in the rules, for this site only." action={saveOverrideAction} submit="Save">
    <OverrideFields {...p} />
  </FormDialog>
);
