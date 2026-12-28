"use client";

import { ArrowUpRight, Bell, BellOff, Link as LinkIcon, MessageCircle, X } from "lucide-react";
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { setWatcherAction, updateTicketAction } from "@/modules/tickets/actions";
import { PRIORITIES, PRIORITY_LABELS, STATUS_LABELS, TICKET_TYPES, TYPE_LABELS } from "@/modules/tickets/constants";
import type { TicketView } from "@/modules/tickets/service";
import { useAction } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Avatar, Badge, Button, Input, Numbers, Switch, textLink } from "@/ui/kit";
import { SelectMenu } from "@/ui/menu";
import { SiteIcon } from "@/ui/site-icon";
import { LabelInput } from "./label-input";
import { openedBy, PriorityBadge } from "./labels";

const Row = ({ label, children }: { label: string; children: ReactNode }) => (
  <div className="space-y-1">
    <p className="type-hint text-muted">{label}</p>
    <div className="min-w-0 break-words">{children}</div>
  </div>
);
const Person = ({ name }: { name: string }) => <span className="flex items-center gap-2"><Avatar name={name} /> <span className="min-w-0 wrap-anywhere">{name}</span></span>;
const NOBODY = "nobody";
/** Not a person of ours, so the ticket names nobody then. */
const CLIENT = "client";
const STATUSES = [{ value: "new", label: STATUS_LABELS.new }, { value: "in_progress", label: STATUS_LABELS.in_progress }, { value: CLIENT, label: "Waiting on client" }, { value: "waiting", label: "Waiting on a colleague" }, { value: "done", label: STATUS_LABELS.done }];

/** What the ticket is, and for people who manage tickets the way to change it. `note` goes at the end: what happens when it is done. */
export function SidePanel({ ticket: t, me, note }: { ticket: TicketView; me: string; note?: ReactNode }) {
  const [pending, run] = useAction();
  const change = (values: Parameters<typeof updateTicketAction>[1]) => run(() => updateTicketAction(t.number, values));
  const people = t.people.map((p) => ({ value: p.id, label: p.id === me ? `${p.name} (you)` : p.name }));
  const withCurrent = (p: { id: string; name: string } | null) => (p && !people.some((x) => x.value === p.id) ? [{ value: p.id, label: p.name }, ...people] : people);
  const { manage } = t.may;
  const status = t.status === "waiting" && !t.waitingOn ? CLIENT : t.status;
  const setStatus = (to: string) => {
    if (!to || to === status) return;
    // A colleague is chosen by itself when there is one on the ticket, and can be changed right after.
    const other = people.find((p) => p.value !== me && [t.assignee?.id, t.requester?.id].includes(p.value)) ?? people.find((p) => p.value !== me) ?? people[0];
    void change(to === CLIENT ? { status: "waiting", waitingOnUserId: null } : to === "waiting" ? { status: "waiting", waitingOnUserId: other?.value } : { status: to as typeof t.status });
  };
  const chats = t.links.filter((l) => l.kind === "chat");
  const aboutLinks = t.links.filter((l) => l.kind !== "chat");
  const follows = t.watchers.some((w) => w.id === me);
  const others = people.filter((p) => !t.watchers.some((w) => w.id === p.value));
  return (
    <aside aria-label="About this ticket" aria-busy={pending} className="grid content-start gap-4 rounded-card border border-line bg-surface-1 p-4 @max-2xl:grid-cols-2 @max-sm:grid-cols-1">
      <Row label="Status">
        {manage
          ? <SelectMenu label="Status" value={status} onValueChange={setStatus} options={STATUSES} className="w-full" />
          : STATUSES.find((s) => s.value === status)!.label}
      </Row>
      {status === "waiting" && (
        <Row label="Waiting on">
          {manage
            ? <SelectMenu label="Waiting on" value={t.waitingOn?.id ?? ""} onValueChange={(id) => id && id !== t.waitingOn?.id && change({ status: "waiting", waitingOnUserId: id })} options={withCurrent(t.waitingOn)} className="w-full" />
            : t.waitingOn && <Person name={t.waitingOn.name} />}
        </Row>
      )}
      <Row label="Site">
        {t.site ? (
          <Link href={`/sites/${t.site.id}`} className="flex items-center gap-2 rounded-control hover:text-brand">
            <SiteIcon name={t.site.name} src={t.site.icon} />
            <span className="min-w-0"><span className="type-label block wrap-anywhere">{t.site.name}</span><span className="type-hint block wrap-anywhere text-muted">{t.site.domain}</span></span>
          </Link>
        ) : <span className="text-muted">General, no site</span>}
      </Row>
      <Row label="Assigned to">
        {manage
          ? <SelectMenu label="Assigned to" value={t.assignee?.id ?? NOBODY} onValueChange={(id) => id && id !== (t.assignee?.id ?? NOBODY) && change({ assigneeId: id === NOBODY ? null : id })} options={[{ value: NOBODY, label: "Nobody" }, ...withCurrent(t.assignee)]} className="w-full" />
          : t.assignee ? <Person name={t.assignee.name} /> : <span className="text-muted">Nobody</span>}
      </Row>
      <Row label="Asked by">{t.requester ? <Person name={t.requester.name} /> : <span className="text-fg-2">{openedBy(t.source) ?? "The system"}</span>}</Row>
      {manage && (
        <Row label="Type">
          <SelectMenu label="Type" value={t.type} onValueChange={(type) => type && type !== t.type && change({ type: type as typeof t.type })} options={TICKET_TYPES.map((value) => ({ value, label: TYPE_LABELS[value] }))} className="w-full" />
        </Row>
      )}
      <Row label="Priority">
        {manage
          ? <SelectMenu label="Priority" value={t.priority} onValueChange={(p) => p && p !== t.priority && change({ priority: p as typeof t.priority })} options={PRIORITIES.map((value) => ({ value, label: PRIORITY_LABELS[value] }))} className="w-full" />
          : t.priority === "normal" ? "Normal" : <PriorityBadge priority={t.priority} />}
      </Row>
      <Row label="Due">{manage ? <DueField key={String(t.dueAt)} due={t.dueAt} onChange={(dueAt) => change({ dueAt })} /> : t.dueAt ? <Numbers>{formatDate(t.dueAt, "UTC", false)}</Numbers> : <span className="text-muted">No date</span>}</Row>
      <Row label="Labels">
        {manage ? <LabelInput value={t.labels} options={t.labelOptions} disabled={pending} onChange={(labels) => change({ labels })} /> : t.labels.length ? <span className="flex flex-wrap gap-1.5">{t.labels.map((l) => <Badge key={l}><bdi>{l}</bdi></Badge>)}</span> : <span className="text-muted">None</span>}
      </Row>
      {chats.length > 0 && (
        <Row label="Discussed in">
          <ul className="space-y-1">{chats.map((l) => <li key={l.id}><Link href={l.href} prefetch={false} className={`${textLink} inline-flex items-start gap-1.5`}><MessageCircle size={14} aria-hidden className="mt-0.5 shrink-0" /> <span className="wrap-anywhere">{l.title.replace(/^Chat message in /, "#")}</span> <ArrowUpRight size={14} aria-hidden className="mt-0.5 shrink-0" /></Link></li>)}</ul>
        </Row>
      )}
      {aboutLinks.length > 0 && (
        <Row label="About">
          <ul className="space-y-1">{aboutLinks.map((l) => <li key={l.id}><Link href={l.href} prefetch={false} className={`${textLink} inline-flex items-start gap-1.5`}><LinkIcon size={14} aria-hidden className="mt-0.5 shrink-0" /> <span className="wrap-anywhere">{l.title}</span></Link></li>)}</ul>
        </Row>
      )}
      <Row label="Following">
        <div className="space-y-2">
          {t.watchers.filter((w) => w.id !== me).map((w) => (
            <div key={w.id} className="flex items-center justify-between gap-1">
              <Person name={w.name} />
              {manage && <Button variant="ghost" size="icon" className="size-7" disabled={pending} aria-label={`${w.name} stops following`} onClick={() => run(() => setWatcherAction(t.number, w.id, false))}><X /></Button>}
            </div>
          ))}
          <Button variant="secondary" disabled={pending} aria-pressed={follows} onClick={() => run(() => setWatcherAction(t.number, me, !follows), follows ? "You don't follow it any more." : "You hear about every reply and change of the status.")}>{follows ? <><BellOff /> Stop following</> : <><Bell /> Follow</>}</Button>
          {manage && others.some((p) => p.value !== me) && <SelectMenu label="Add someone who follows it" value="" onValueChange={(id) => id && run(() => setWatcherAction(t.number, id, true))} options={[{ value: "", label: "Add someone" }, ...others.filter((p) => p.value !== me)]} className="w-full" />}
        </div>
      </Row>
      <Row label="Client sees it">
        {manage
          ? <label className="flex w-fit items-center gap-2"><Switch checked={t.clientVisible} disabled={pending} onChange={(e) => change({ clientVisible: e.target.checked })} /> <span className="text-fg-2">{t.clientVisible ? "Yes" : "No"}</span></label>
          : t.clientVisible ? "Yes" : "No"}
        <p className="type-hint mt-1 text-hint">Clients have no portal yet. This is for later.</p>
      </Row>
      {note && <div className="type-hint border-t border-line pt-4 text-hint @max-2xl:col-span-full">{note}</div>}
    </aside>
  );
}

/** Saves by itself, but not while the date is still being typed. */
function DueField({ due, onChange }: { due: Date | null; onChange: (day: string | null) => void }) {
  const saved = due?.toISOString().slice(0, 10) ?? "";
  const [value, setValue] = useState(saved);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const save = (day: string) => {
    clearTimeout(timer.current);
    // "0202-01-05" is a year that is half typed.
    if (day !== saved && (!day || day >= "2000")) onChange(day || null);
  };
  return (
    <div className="flex items-center gap-1">
      <Input
        type="date" aria-label="Due" value={value} min="2000-01-01" max="2100-12-31"
        onChange={(e) => {
          const day = e.target.value;
          setValue(day);
          clearTimeout(timer.current);
          // Empty is also what a half typed date gives, so removing it has its own button.
          if (day) timer.current = setTimeout(() => save(day), 800);
        }}
        onBlur={() => (value ? save(value) : setValue(saved))}
      />
      {saved && <Button variant="ghost" onClick={() => save("")}>Clear</Button>}
    </div>
  );
}

