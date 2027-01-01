"use client";

import { Pencil, Plus } from "lucide-react";
import { useState, useTransition } from "react";
import { withPassword } from "@/ui/confirm-password";
import { Dialog } from "@/ui/dialog";
import { ActionButton } from "@/ui/form";
import { Button, Field, Input, Notice, Select } from "@/ui/kit";
import { Segmented } from "@/ui/segmented";
import { toast } from "@/ui/toast";
import { deletePolicyAction, savePolicyAction, switchPolicyAction } from "../actions";
import { beyondTrash, EVERY, everyText, KEEP_DAYS, WEEKDAYS, type PolicyInput, type Scope } from "../cleanup/many";
import type { CleanupRules } from "../cleanup/words";
import { Check, EMPTY } from "./cleanup";
import { ManyRules, type SiteBoxes } from "./many-cleanup";

export interface PolicyBox { id: string; address: string; site: string }
const NEW: PolicyInput = { name: "", enabled: true, dryRun: false, scope: { kind: "all" }, rules: { ...EMPTY, olderDays: null, roles: ["junk"] }, every: "weekly", weekday: 0, monthday: 1, at: "03:30" };

/** One click for the usual ones. */
export const AddSuggested = ({ policy }: { policy: PolicyInput }) => <ActionButton action={savePolicyAction.bind(null, null, policy)} done="Added. The first run only looks.">Add</ActionButton>;

export const PolicySwitch = ({ id, name, on }: { id: string; name: string; on: boolean }) => <ActionButton action={switchPolicyAction.bind(null, id, !on)}>{on ? "Switch off" : "Switch on"}<span className="sr-only"> {name}</span></ActionButton>;
export const DeletePolicy = ({ id, name }: { id: string; name: string }) => <ActionButton action={deletePolicyAction.bind(null, id)} variant="danger" title={`Delete “${name}”?`} confirm="It doesn't run any more. What it did stays in the list of runs.">Delete</ActionButton>;

export function PolicyDialog({ policy, sites, boxes }: { policy?: PolicyInput & { id: string }; sites: SiteBoxes[]; boxes: PolicyBox[] }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen} title={policy ? `Change “${policy.name}”` : "New cleanup policy"} className="max-w-2xl" trigger={policy ? <Button variant="secondary"><Pencil /> Edit<span className="sr-only"> {policy.name}</span></Button> : <Button><Plus /> New policy</Button>}>
      <PolicyForm policy={policy} sites={sites} boxes={boxes} onDone={() => setOpen(false)} />
    </Dialog>
  );
}

export function PolicyForm({ policy, sites, boxes, onDone }: { policy?: PolicyInput & { id: string }; sites: SiteBoxes[]; boxes: PolicyBox[]; onDone: () => void }) {
  const [p, setP] = useState<PolicyInput>(policy ?? NEW);
  const [error, setError] = useState<string | null>(null);
  const [pending, run] = useTransition();
  const set = (change: Partial<PolicyInput>) => setP((now) => ({ ...now, ...change }));
  const rules = (change: Partial<CleanupRules>) => setP((now) => ({ ...now, rules: { ...now.rules, ...change } }));
  const ids = p.scope.kind === "all" ? [] : p.scope.ids;
  const list = p.scope.kind === "sites" ? sites.map((s) => ({ id: s.id, label: s.name, hint: undefined })) : boxes.map((b) => ({ id: b.id, label: b.address, hint: b.site }));
  const tick = (id: string, on: boolean) => set({ scope: { kind: p.scope.kind as "sites", ids: on ? [...ids, id] : ids.filter((x) => x !== id) } });
  return (
    <form
      className="space-y-5"
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        run(async () => {
          setError(null);
          const res = await withPassword(() => savePolicyAction(policy?.id ?? null, p));
          if (!res?.ok) return setError(res?.error ?? "Something went wrong. Try again.");
          toast.success(res.ok);
          onDone();
        });
      }}
    >
      <Field label="Name"><Input required maxLength={80} value={p.name} onChange={(e) => set({ name: e.target.value })} /></Field>
      <div className="space-y-2">
        <Segmented<Scope["kind"]> label="Which mailboxes" value={p.scope.kind} onChange={(kind) => set({ scope: kind === "all" ? { kind } : { kind, ids: [] } })} options={[{ value: "all", label: "All sites" }, { value: "sites", label: "Some sites" }, { value: "mailboxes", label: "Some mailboxes" }]} />
        {p.scope.kind !== "all" && <div className="grid max-h-48 gap-x-4 overflow-y-auto sm:grid-cols-2">{list.map((x) => <Check key={x.id} label={x.label} hint={x.hint} checked={ids.includes(x.id)} onChange={(e) => tick(x.id, e.target.checked)} />)}</div>}
      </div>
      <ManyRules r={p.rules} set={rules} dates={false} />
      {beyondTrash(p.rules)
        ? <Notice tone="warn" title="This reaches real emails, not only spam and trash">They are moved to Trash, never deleted for good. Nobody looks at a preview before each run, so choose the age with care.</Notice>
        : <p className="type-hint text-muted">What is in Spam and Trash is deleted for good.</p>}
      <p className="type-hint text-muted">The age is that of the email, not how long it is in the trash. What our cleanups move to Trash stays there for at least {KEEP_DAYS} days.</p>
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="How often"><Select value={p.every} onChange={(e) => set({ every: e.target.value as PolicyInput["every"] })}>{EVERY.map((x) => <option key={x} value={x}>{everyText(x)}</option>)}</Select></Field>
        {p.every === "weekly" && <Field label="Day"><Select value={p.weekday} onChange={(e) => set({ weekday: Number(e.target.value) })}>{WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</Select></Field>}
        {p.every === "monthly" && <Field label="Day of the month"><Select value={p.monthday} onChange={(e) => set({ monthday: Number(e.target.value) })}>{Array.from({ length: 28 }, (_, i) => <option key={i} value={i + 1}>{i + 1}</option>)}</Select></Field>}
        <Field label="Time"><Input type="time" required value={p.at} onChange={(e) => set({ at: e.target.value })} /></Field>
      </div>
      <Check label="Dry run" hint="It only looks and sends the summary. The first run of a new or changed policy always does that." checked={p.dryRun} onChange={(e) => set({ dryRun: e.target.checked })} />
      <Check label="On" checked={p.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
      {error && <Notice tone="error">{error}</Notice>}
      <Button type="submit" disabled={pending}>{pending ? "Saving…" : "Save policy"}</Button>
    </form>
  );
}
