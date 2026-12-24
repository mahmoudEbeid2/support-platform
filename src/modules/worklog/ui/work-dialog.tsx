"use client";

import { Plus, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { logWorkAction, updateWorkAction } from "@/modules/worklog/actions";
import { WORK_LABELS, WORK_TYPES } from "@/modules/worklog/constants";
import type { WorkEntry } from "@/modules/worklog/service";
import { Dialog } from "@/ui/dialog";
import { ActionForm } from "@/ui/form";
import { Button, Field, Input, Select, Textarea } from "@/ui/kit";
import { toast } from "@/ui/toast";

interface Link { key: number; label: string; url: string }
let keys = 0;

/** New work on a site, or an entry to change. `askFor`: the word in the address that opens it, for right after a ticket is done. */
export function WorkDialog({ siteId, entry, today, trigger, askFor, title, description }: {
  siteId: string;
  entry?: WorkEntry;
  /** In the workspace's time zone. Nothing can be logged after it. */
  today: string;
  trigger: ReactNode;
  askFor?: string;
  title?: string;
  description?: string;
}) {
  const params = useSearchParams();
  const router = useRouter();
  const path = usePathname();
  const asked = !!askFor && params.get(askFor) !== null;
  const [own, setOwn] = useState(false);
  const setOpen = (open: boolean) => {
    setOwn(open);
    if (open || !asked) return;
    const next = new URLSearchParams(params);
    next.delete(askFor);
    router.replace(next.size ? `${path}?${next}` : path, { scroll: false });
  };
  return (
    <Dialog open={own || asked} onOpenChange={setOpen} trigger={trigger} title={(asked && title) || (entry ? "Edit the entry" : "Log work")} description={asked ? description : undefined} className="max-w-xl">
      <WorkForm siteId={siteId} entry={entry} today={today} onDone={(message) => {
        setOpen(false);
        toast.success(message);
      }} />
    </Dialog>
  );
}

function WorkForm({ siteId, entry: e, today, onDone }: { siteId: string; entry?: WorkEntry; today: string; onDone: (message: string) => void }) {
  const [links, setLinks] = useState<Link[]>(() => (e?.links ?? []).map((l) => ({ ...l, key: ++keys })));
  const change = (key: number, values: Partial<Link>) => setLinks((all) => all.map((l) => (l.key === key ? { ...l, ...values } : l)));
  return (
    <ActionForm
      submit={e ? "Save" : "Log work"} onDone={onDone}
      action={(state, fd) => {
        fd.set("links", JSON.stringify(links.filter((l) => l.url.trim()).map(({ label, url }) => ({ label, url }))));
        return e ? updateWorkAction(e.id, state, fd) : logWorkAction(siteId, state, fd);
      }}
    >
      <Field label="What was done"><Input name="title" dir="auto" defaultValue={e?.title} maxLength={200} required placeholder="New homepage banner" /></Field>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Type"><Select name="type" defaultValue={e?.type ?? "design"}>{WORK_TYPES.map((t) => <option key={t} value={t}>{WORK_LABELS[t]}</option>)}</Select></Field>
        <Field label="Date"><Input name="doneAt" type="date" defaultValue={e?.doneAt ?? today} max={today} required /></Field>
        <Field label="Minutes (optional)"><Input name="durationMinutes" type="number" min={1} max={100000} defaultValue={e?.durationMinutes ?? ""} /></Field>
      </div>
      <Field label="Details (optional)"><Textarea name="description" dir="auto" rows={3} defaultValue={e?.description} maxLength={5000} /></Field>
      <fieldset className="space-y-2">
        <legend className="type-label text-fg-2">Links (optional)</legend>
        {links.map((l) => (
          <div key={l.key} className="flex flex-wrap items-center gap-2">
            <Input aria-label="Name of the link" placeholder="Figma, PR, before…" value={l.label} maxLength={80} onChange={(x) => change(l.key, { label: x.target.value })} className="w-36 max-sm:flex-1" />
            <Input aria-label="Address of the link" type="url" placeholder="https://" value={l.url} onChange={(x) => change(l.key, { url: x.target.value })} className="flex-1 max-sm:order-last max-sm:w-full max-sm:flex-none" />
            <Button variant="ghost" size="icon" aria-label="Remove the link" onClick={() => setLinks((all) => all.filter((x) => x.key !== l.key))}><X /></Button>
          </div>
        ))}
        {links.length < 20 && <Button variant="ghost" onClick={() => setLinks((all) => [...all, { key: ++keys, label: "", url: "" }])}><Plus /> Add a link</Button>}
      </fieldset>
    </ActionForm>
  );
}
