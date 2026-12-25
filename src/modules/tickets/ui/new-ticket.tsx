"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";
import { createTicketAction } from "@/modules/tickets/actions";
import { PRIORITIES, PRIORITY_LABELS, TICKET_TYPES, TYPE_LABELS, ticketPath, type TicketType } from "@/modules/tickets/constants";
import type { NewTicketOptions } from "@/modules/tickets/service";
import { Dialog } from "@/ui/dialog";
import { AttachButton, fileEvents, UploadList, useUploads, type Attached } from "@/ui/files";
import { ActionForm } from "@/ui/form";
import { Field, Input, Select } from "@/ui/kit";
import { MessageField } from "@/ui/message-field";
import { toast } from "@/ui/toast";
import { LabelInput } from "./label-input";

/** What is filled in already, when the ticket is made from something else. */
export interface TicketStart {
  title: string;
  description: string;
  files: Attached[];
  /** Saves it, together with where it came from. The page stays open. */
  action: typeof createTicketAction;
}
interface Route { assigneeId: string | null; people: { id: string; name: string }[] }

/** Opens from a button, or with `open` from the address. `siteId`: chosen already, on the page of a site. */
export function NewTicketDialog({ options, siteId, start, trigger, open, onOpenChange }: { options: NewTicketOptions; siteId?: string; start?: TicketStart; trigger?: ReactNode; open?: boolean; onOpenChange?: (open: boolean) => void }) {
  const [own, setOwn] = useState(false);
  const shown = open ?? own;
  const set = onOpenChange ?? setOwn;
  return (
    <Dialog open={shown} onOpenChange={set} trigger={trigger} title="New ticket" description="What do you need, and on which site?" className="max-w-xl">
      <NewTicketForm options={options} siteId={siteId} start={start} onDone={() => set(false)} />
    </Dialog>
  );
}

function NewTicketForm({ options, siteId, start, onDone }: { options: NewTicketOptions; siteId?: string; start?: TicketStart; onDone: () => void }) {
  const router = useRouter();
  const [site, setSite] = useState(siteId && options.sites.some((s) => s.id === siteId) ? siteId : options.sites.length === 1 && !options.withoutSite ? options.sites[0]!.id : "");
  const [type, setType] = useState<TicketType>("design");
  const [body, setBody] = useState(start?.description ?? "");
  /** Empty: whoever is responsible. */
  const [assignee, setAssignee] = useState("");
  const [route, setRoute] = useState<(Route & { about: string }) | null>(null);
  const [labels, setLabels] = useState<string[]>([]);
  const uploads = useUploads("tickets", start?.files);
  const about = `${site}|${type}`;
  const ready = !!site || options.withoutSite;
  useEffect(() => {
    if (!ready) return;
    const stop = new AbortController();
    fetch(`/api/tickets/routing?${new URLSearchParams({ site, type })}`, { signal: stop.signal })
      .then(async (res) => { if (res.ok) setRoute({ ...((await res.json()) as Route), about: `${site}|${type}` }); })
      // The server chooses anyway when it is sent.
      .catch(() => {});
    return () => stop.abort();
  }, [site, type, ready]);
  const people = ready ? (route?.people ?? []) : [];
  const chosen = people.some((p) => p.id === assignee) ? assignee : "";
  const routed = route?.about === about ? people.find((p) => p.id === route.assigneeId)?.name : undefined;
  return (
    <ActionForm
      submit={uploads.busy ? "Uploading files…" : "Open ticket"} pendingLabel="Opening…"
      action={async (state, fd) => {
        if (uploads.busy) return { error: "Wait until the files are uploaded." };
        fd.set("labels", JSON.stringify(labels));
        fd.set("files", JSON.stringify(uploads.ids));
        return (start?.action ?? createTicketAction)(state, fd);
      }}
      onDone={(number) => {
        toast.success(`Ticket #${number} is open.`);
        onDone();
        if (!start) router.push(ticketPath(Number(number)));
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Site">
          <Select name="siteId" value={site} onChange={(e) => setSite(e.target.value)} required={!options.withoutSite}>
            <option value="">{options.withoutSite ? "General, no site" : "Choose a site"}</option>
            {options.sites.map((s) => <option key={s.id} value={s.id}>{s.name === s.domain ? s.name : `${s.name} (${s.domain})`}</option>)}
          </Select>
        </Field>
        <Field label="Type">
          <Select name="type" value={type} onChange={(e) => setType(e.target.value as TicketType)}>{TICKET_TYPES.map((t) => <option key={t} value={t}>{TYPE_LABELS[t]}</option>)}</Select>
        </Field>
      </div>
      <Field label="Title"><Input name="title" defaultValue={start?.title} dir="auto" maxLength={200} required placeholder="Change the banner on the homepage" /></Field>
      <div {...fileEvents(uploads)} className="space-y-2">
        <Field label="Description"><MessageField name="description" value={body} onValue={setBody} people={people} rows={4} maxLength={20_000} placeholder="What should change, and where? Pictures can be pasted here." /></Field>
        <UploadList uploads={uploads} />
        <AttachButton uploads={uploads} />
      </div>
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Assigned to">
          <Select name="assigneeId" value={chosen} onChange={(e) => setAssignee(e.target.value)}>
            <option value="">{routed ?? (ready ? "Whoever is responsible" : "Choose a site first")}</option>
            {people.filter((p) => p.name !== routed).map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Field label="Priority"><Select name="priority" defaultValue="normal">{PRIORITIES.map((p) => <option key={p} value={p}>{PRIORITY_LABELS[p]}</option>)}</Select></Field>
        <Field label="Due (optional)"><Input name="dueAt" type="date" /></Field>
      </div>
      <div className="space-y-1"><p aria-hidden className="type-label text-fg-2">Labels (optional)</p><LabelInput value={labels} onChange={setLabels} options={options.labels} /></div>
    </ActionForm>
  );
}
