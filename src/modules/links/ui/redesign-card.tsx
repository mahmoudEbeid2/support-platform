"use client";

import { ArrowRight, Ellipsis, ExternalLink, Flag, Palette, Pencil, Plus, Square, Trash2, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { cn } from "@/ui/cn";
import { ConfirmDialog, Dialog } from "@/ui/dialog";
import { ActionButton, ActionForm, FormDialog, useAction } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Avatar, Badge, Button, Card, Field, Input, Notice, Select, Skeleton, Textarea, textLink, type Tone } from "@/ui/kit";
import { DropdownMenu, SelectMenu } from "@/ui/menu";
import { toast } from "@/ui/toast";
import { linkPath } from "../constants";
import type { RedesignView } from "../redesign";
import { addPageAction, endRedesignAction, pageStatusAction, removePageAction, startRedesignAction, updatePageAction, updateRedesignAction } from "../redesign-actions";
import type { PageIdea } from "../redesign-pages";
import { NEXT_STEP, PAGE_STATUS_LABELS, PAGE_STATUSES, type PageStatus } from "../redesign-status";

const pathOf = (url: string) => {
  const { pathname } = new URL(url);
  try { return decodeURI(pathname); } catch { return pathname; }
};
type Page = RedesignView["pages"][number];
interface Person { id: string; name: string }
const TONE: Record<PageStatus, Tone> = { waiting_design: "off", design_received: "neutral", in_progress: "neutral", implemented: "warn", reviewed: "neutral", live: "ok" };
const dueText = (day: string) => formatDate(`${day}T00:00:00Z`, "UTC", false);

/** "4 of 7 pages live", with a bar. */
export const RedesignProgress = ({ redesign: r, today, said }: { redesign: RedesignView; today: string; /** The number is next to it already. */ said?: boolean }) => (
  <div className="space-y-2">
    <p className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      {!said && <span className="type-label"><span className="num">{r.live}</span> of <span className="num">{r.pages.length}</span> pages live</span>}
      <span className="type-hint text-muted">{[r.owner, r.dueOn && r.status === "running" && (r.dueOn < today ? <span key="d" className="text-warn-text">was due {dueText(r.dueOn)}</span> : `due ${dueText(r.dueOn)}`)].filter(Boolean).map((x, i) => <span key={i}>{i > 0 && " · "}{x}</span>)}</span>
    </p>
    <div role="progressbar" aria-label="Pages live" aria-valuemin={0} aria-valuemax={r.pages.length} aria-valuenow={r.live} className="flex h-2 gap-0.5 overflow-hidden rounded-full">
      {[...r.pages].sort((a, b) => PAGE_STATUSES.indexOf(b.status) - PAGE_STATUSES.indexOf(a.status)).map((p) => <span key={p.id} className={cn("flex-1", p.status === "live" ? "bg-ok" : p.status === "waiting_design" ? "bg-surface-3" : "bg-brand")} />)}
    </div>
  </div>
);

export function RedesignCard({ redesign: r, people, designs, today }: { redesign: RedesignView; people: Person[]; designs: { id: string; name: string }[]; /** In the workspace's time zone. */ today: string }) {
  const running = r.status === "running";
  const manage = r.canManage && running;
  const [stopping, setStopping] = useState(false);
  const [editing, setEditing] = useState(false);
  const [, run] = useAction();
  const allLive = r.pages.length > 0 && r.live === r.pages.length;
  return (
    <section id="redesign" className="scroll-mt-20">
      <Card
        title={<span className="flex flex-wrap items-center gap-2"><span dir="auto">{r.title}</span>{!running && <Badge tone={r.status === "finished" ? "ok" : "off"}>{r.status === "finished" ? "Finished" : "Stopped"}</Badge>}</span>}
        actions={manage && (
          <div className="flex flex-wrap gap-2">
            {allLive && <ActionButton action={endRedesignAction.bind(null, r.id, "finished")}><Flag /> Finish the redesign</ActionButton>}
            <FormDialog label="Add page" icon={<Plus />} title="Add a page to the redesign" action={addPageAction.bind(null, r.id)} submit="Add page">
              <Field label="Name"><Input name="name" dir="auto" required maxLength={120} placeholder="Contact" /></Field>
              <Field label="Address now (optional)"><Input name="currentUrl" type="url" placeholder="https://" /></Field>
            </FormDialog>
            <DropdownMenu trigger={<Button variant="secondary" size="icon" aria-label="More about the redesign"><Ellipsis /></Button>} groups={[[{ label: "Edit", icon: Pencil, onSelect: () => setTimeout(() => setEditing(true)) }], [{ label: "Stop the redesign", icon: Square, danger: true, onSelect: () => setTimeout(() => setStopping(true)) }]]} />
          </div>
        )}
      >
        <RedesignProgress redesign={r} today={today} />
        <ul className="mt-4 divide-y divide-line border-t border-line">
          {r.pages.map((p) => <PageRow key={p.id} page={p} siteId={r.siteId} manage={manage} people={people} designs={designs} />)}
        </ul>
      </Card>
      <ConfirmDialog open={stopping} onOpenChange={setStopping} title="Stop this redesign?" confirm="Stop it" onConfirm={() => run(() => endRedesignAction(r.id, "stopped"))}>It leaves the overview, and its pages can&apos;t be changed any more. The designs stay in the links. You can start a new one.</ConfirmDialog>
      <Dialog open={editing} onOpenChange={setEditing} title="Edit the redesign">
        <ActionForm action={updateRedesignAction.bind(null, r.id)} submit="Save" onDone={(m) => { setEditing(false); toast.success(m); }}><Fields people={people} start={r} /></ActionForm>
      </Dialog>
    </section>
  );
}

const Fields = ({ people, start }: { people: Person[]; start?: { title: string; ownerId: string | null; dueOn: string | null } }) => (
  <>
    <Field label="Title"><Input name="title" dir="auto" defaultValue={start?.title ?? "Redesign"} required maxLength={120} /></Field>
    <div className="grid gap-4 sm:grid-cols-2">
      <Field label="Who leads it (optional)"><PersonSelect name="ownerId" people={people} value={start?.ownerId ?? ""} /></Field>
      <Field label="Due (optional)"><Input name="dueOn" type="date" defaultValue={start?.dueOn ?? ""} /></Field>
    </div>
  </>
);
const PersonSelect = ({ name, people, value }: { name: string; people: Person[]; value: string }) => <Select name={name} defaultValue={value}><option value="">Nobody</option>{people.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select>;
const out = (label: string, url: string, about: string) => <a href={url} target="_blank" rel="noreferrer" aria-label={`${label}: ${about}`} className={`${textLink} inline-flex items-center gap-1`}>{label} <ExternalLink size={14} aria-hidden /></a>;

function PageRow({ page: p, siteId, manage, people, designs }: { page: Page; siteId: string; manage: boolean; people: Person[]; designs: { id: string; name: string }[] }) {
  const [pending, run] = useAction();
  const [dialog, setDialog] = useState<"edit" | "remove" | null>(null);
  const next = NEXT_STEP[p.status];
  const move = (to: PageStatus) => run(() => pageStatusAction(p.id, to));
  const list = p.linkId && !designs.some((d) => d.id === p.linkId) ? [{ id: p.linkId, name: p.design?.name ?? "A private link" }, ...designs] : designs;
  return (
    <li className="grid items-center gap-x-4 gap-y-2 py-3 last:pb-0 md:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_auto]">
      <div className="min-w-0 space-y-0.5">
        <p dir="auto" className="type-label wrap-anywhere">{p.name}</p>
        <p className="type-hint flex flex-wrap gap-x-3 gap-y-1">
          {p.design ? <><Link href={linkPath(siteId, p.design.id)} scroll={false} className={textLink}>Design v{p.design.number}</Link>{out("Open the design", p.design.url, p.name)}</> : <span className="text-hint">{p.linkId ? "Private design" : "No design yet"}</span>}
          {p.url && out(p.status === "live" ? "Live page" : "Page now", p.url, p.name)}
        </p>
        {p.notes && <p dir="auto" className="type-hint whitespace-pre-line text-muted">{p.notes}</p>}
      </div>
      <div className="flex min-w-0 items-center gap-2 text-fg-2">{p.assignee ? <><Avatar name={p.assignee} /> <span className="min-w-0 truncate">{p.assignee}</span></> : <span className="text-hint">Nobody is assigned</span>}</div>
      <div className="flex flex-wrap items-center gap-2 md:justify-end">
        {manage ? <SelectMenu label={`Status of ${p.name}`} value={p.status} onValueChange={(to) => to && to !== p.status && move(to as PageStatus)} options={PAGE_STATUSES.map((s) => ({ value: s, label: PAGE_STATUS_LABELS[s] }))} /> : <Badge tone={TONE[p.status]}>{PAGE_STATUS_LABELS[p.status]}</Badge>}
        {manage && next && <Button variant="secondary" disabled={pending} onClick={() => move(next.to)}>{next.label} <ArrowRight className="rtl:rotate-180" /></Button>}
        {manage && <DropdownMenu trigger={<Button variant="ghost" size="icon" aria-label={`More about ${p.name}`}><Ellipsis /></Button>} groups={[[{ label: "Edit", icon: Pencil, onSelect: () => setTimeout(() => setDialog("edit")) }], [{ label: "Remove", icon: Trash2, danger: true, onSelect: () => setTimeout(() => setDialog("remove")) }]]} />}
      </div>
      <ConfirmDialog open={dialog === "remove"} onOpenChange={(on) => !on && setDialog(null)} title={`Remove ${p.name}?`} confirm="Remove" onConfirm={() => run(() => removePageAction(p.id))}>It isn&apos;t a part of the redesign any more. Its design stays in the links.</ConfirmDialog>
      <Dialog open={dialog === "edit"} onOpenChange={(on) => !on && setDialog(null)} title={`Edit ${p.name}`}>
        <ActionForm action={updatePageAction.bind(null, p.id)} submit="Save" onDone={(m) => { setDialog(null); toast.success(m); }}>
          <Field label="Name"><Input name="name" dir="auto" defaultValue={p.name} required maxLength={120} /></Field>
          <Field label="Address now (optional)"><Input name="currentUrl" type="url" defaultValue={p.url ?? ""} placeholder="https://" /></Field>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Design"><Select name="linkId" defaultValue={p.linkId ?? ""}><option value="">None</option>{list.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
            <Field label="Assigned to"><PersonSelect name="assigneeId" people={p.assigneeId && !people.some((x) => x.id === p.assigneeId) ? [{ id: p.assigneeId, name: p.assignee ?? "" }, ...people] : people} value={p.assigneeId ?? ""} /></Field>
          </div>
          <Field label="Notes (optional)"><Textarea name="notes" dir="auto" rows={3} maxLength={2000} defaultValue={p.notes} /></Field>
        </ActionForm>
      </Dialog>
    </li>
  );
}

/** `suggest`: the pages of the site now. */
export function StartRedesign({ siteId, people, suggest, trigger }: { siteId: string; people: Person[]; suggest: () => Promise<{ value?: PageIdea[]; error?: string }>; trigger?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen} trigger={trigger ?? <Button variant="secondary"><Palette /> Start a redesign</Button>} title="Start a redesign" description="Follow each page from its design until it is live." className="max-w-xl">
      <StartForm siteId={siteId} people={people} suggest={suggest} onDone={(m) => { setOpen(false); toast.success(m); }} />
    </Dialog>
  );
}

function StartForm({ siteId, people, suggest, onDone }: { siteId: string; people: Person[]; suggest: () => Promise<{ value?: PageIdea[]; error?: string }>; onDone: (message: string) => void }) {
  const [pages, setPages] = useState<(PageIdea & { on: boolean })[] | null>(null);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  useEffect(() => {
    let over = false;
    void suggest().catch(() => ({ value: undefined, error: undefined })).then((a) => {
      if (over) return;
      // What was typed meanwhile stays.
      setPages((mine) => [...(a.value ?? []).map((p) => ({ ...p, on: true })), ...(mine ?? [])]);
      if (!a.value) setError(a.error ?? "We couldn't look for the pages. Add them by hand.");
    });
    return () => { over = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- once, when it opens
  }, []);
  const add = () => {
    if (!name.trim()) return;
    setPages((all) => [...(all ?? []), { name: name.trim(), url: "", on: true }]);
    setName("");
  };
  const change = (i: number, to: Partial<PageIdea & { on: boolean }>) => setPages((all) => all!.map((p, n) => (n === i ? { ...p, ...to } : p)));
  const chosen = pages?.filter((p) => p.on) ?? [];
  return (
    <ActionForm submit={chosen.length ? `Start with ${chosen.length} page${chosen.length === 1 ? "" : "s"}` : "Start"} pendingLabel="Starting…" onDone={onDone} action={async (s, fd) => {
      fd.set("pages", JSON.stringify(chosen.map((p) => ({ name: p.name, currentUrl: p.url }))));
      return startRedesignAction(siteId, s, fd);
    }}>
      <Fields people={people} />
      <fieldset className="space-y-2">
        <legend className="type-label mb-1 text-fg-2">Pages</legend>
        <p className="type-hint text-hint">From the menu and the sitemap of the site. Take out what isn&apos;t a part of it.</p>
        {error && <Notice tone="warn">{error}</Notice>}
        {pages === null && !error ? <div role="status" className="space-y-2"><span className="sr-only">Looking for the pages</span><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div> : (
          <ul className="max-h-72 overflow-y-auto rounded-control border border-line p-1 empty:hidden">
            {pages?.map((p, i) => (
              <li key={i} className="flex items-center gap-3 rounded-control px-2 py-1">
                <input type="checkbox" aria-label={p.name} checked={p.on} onChange={(e) => change(i, { on: e.target.checked })} />
                <Input aria-label="Name of the page" dir="auto" value={p.name} maxLength={120} onChange={(e) => change(i, { name: e.target.value })} className="w-40 shrink-0 sm:w-52" />
                <span className="type-hint min-w-0 flex-1 truncate text-muted" title={p.url}>{p.url && pathOf(p.url)}</span>
                {!p.url && <Button variant="ghost" size="icon" className="size-7" aria-label={`Take out ${p.name}`} onClick={() => setPages((all) => all!.filter((_, n) => n !== i))}><X /></Button>}
              </li>
            ))}
          </ul>
        )}
        <div className="flex gap-2">
          <Input aria-label="Another page" dir="auto" value={name} maxLength={120} placeholder="Another page" onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); add(); } }} />
          <Button variant="secondary" onClick={add}><Plus /> Add</Button>
        </div>
      </fieldset>
    </ActionForm>
  );
}
