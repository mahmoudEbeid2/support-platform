"use client";

import { Search, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { PRIORITIES, PRIORITY_LABELS, STATUS_LABELS, TICKET_STATUSES, TICKET_TYPES, TYPE_LABELS, ticketPath } from "@/modules/tickets/constants";
import type { TicketRow } from "@/modules/tickets/service";
import { chipStyle } from "@/ui/chip";
import { cn } from "@/ui/cn";
import { FilterChips, useFilters } from "@/ui/filters";
import { formatDate } from "@/ui/format";
import { Ago } from "@/ui/health";
import { Button, Empty, Input } from "@/ui/kit";
import { Popover, SelectMenu } from "@/ui/menu";
import { plain } from "@/ui/plain";
import { openedBy, PriorityBadge, TicketStatusBadge, TypeBadge } from "./labels";

type Show = "" | "turn" | "mine" | "done";
const SHOWS: { value: Show; label: string; has: (t: TicketRow) => boolean; empty: string }[] = [
  { value: "turn", label: "Waiting on me", has: (t) => t.mine.turn, empty: "Nothing is waiting on you." },
  { value: "mine", label: "Mine", has: (t) => t.mine.assigned && t.status !== "done", empty: "You have no open tickets." },
  { value: "", label: "Active", has: (t) => t.status !== "done", empty: "No open tickets." },
  { value: "done", label: "Done", has: (t) => t.status === "done", empty: "Nothing is done yet." },
];
const KEYS = ["show", "q", "site", "status", "type", "assignee", "priority", "label"] as const;
const NONE = { q: "", site: "", status: "", type: "", assignee: "", priority: "", label: "" };
/** Tickets without a site, in the filter for the site. */
const GENERAL = "general";
const choices = (pairs: (readonly [string, string])[]) => [...new Map(pairs)].map(([value, label]) => ({ value, label })).sort((a, b) => a.label.localeCompare(b.label));

/** One ticket. The link covers the row. */
export const TicketItem = ({ ticket: t, tz, active, query = "", hideSite }: { ticket: TicketRow; tz: string; active?: boolean; query?: string; hideSite?: boolean }) => {
  const at = t.doneAt ?? t.createdAt;
  const by = openedBy(t.source);
  const badges = <><PriorityBadge priority={t.priority} /><TicketStatusBadge status={t.status} waitingOn={t.waitingOn} onMe={t.mine.turn} /></>;
  return (
    <li className={cn("relative space-y-1.5 border-b border-line px-4 py-3 last:border-0 hover:bg-surface-3", active && "bg-surface-3")}>
      <div className={cn("flex items-center gap-2", hideSite && "flex-wrap gap-y-1.5")}>
        <TypeBadge type={t.type} />
        <span className="num type-hint text-hint">#{t.number}</span>
        {hideSite && badges}
        <span className="type-hint ms-auto text-hint"><Ago date={at} exact={formatDate(at, tz)} /></span>
      </div>
      <Link href={`${ticketPath(t.number)}${query}`} prefetch={false} aria-current={active ? "page" : undefined} className="type-label flex items-baseline gap-2 after:absolute after:inset-0 focus-visible:outline-none focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand">
        <span dir="auto" className={cn("line-clamp-2 min-w-0 flex-1 text-start wrap-anywhere", !t.unread && "text-fg-2")}>{t.title}</span>
        {t.unread && <span className="size-2 shrink-0 self-center rounded-full bg-brand"><span className="sr-only">Unread</span></span>}
      </Link>
      {t.labels.length > 0 && <p className="type-hint flex flex-wrap gap-x-2 text-muted">{t.labels.map((l) => <bdi key={l} className="wrap-anywhere">{l}</bdi>)}</p>}
      {/* The page of a site has room for the badges above, and says which site it is. */}
      {hideSite ? by && <p className="type-hint text-muted">{by}</p> : (
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          <span className="type-hint min-w-0 truncate text-muted">{[t.site ?? "General", by].filter(Boolean).join(" · ")}</span>
          <span className="ms-auto flex flex-wrap gap-1.5">{badges}</span>
        </div>
      )}
    </li>
  );
};

/** Next to the open ticket. On a phone it is a page of its own. */
export function TicketList({ tickets, tz }: { tickets: TicketRow[]; tz: string }) {
  const { values: f, change } = useFilters(KEYS);
  const open = Number(useSelectedLayoutSegment());
  const show = SHOWS.find((s) => s.value === f.show) ?? SHOWS[2]!;
  const menus = [
    { key: "site", label: "Site", all: "All", options: [...(tickets.some((t) => !t.siteId) ? [{ value: GENERAL, label: "General, no site" }] : []), ...choices(tickets.flatMap((t) => (t.siteId && t.site ? [[t.siteId, t.site] as const] : [])))] },
    { key: "status", label: "Status", all: "Any status", options: TICKET_STATUSES.map((value) => ({ value, label: STATUS_LABELS[value] })) },
    { key: "type", label: "Type", all: "All types", options: TICKET_TYPES.map((value) => ({ value, label: TYPE_LABELS[value] })) },
    { key: "assignee", label: "Assigned to", all: "Anyone", options: choices(tickets.flatMap((t) => (t.assigneeId && t.assignee ? [[t.assigneeId, t.assignee] as const] : []))) },
    { key: "priority", label: "Priority", all: "Any priority", options: PRIORITIES.map((value) => ({ value, label: PRIORITY_LABELS[value] })) },
    { key: "label", label: "Label", all: "Any label", options: choices(tickets.flatMap((t) => t.labels.map((l) => [l, l] as const))) },
  ] as const;
  const chosen = menus.filter((m) => m.options.some((o) => o.value === f[m.key]));
  const on = (key: (typeof menus)[number]["key"]) => (chosen.some((m) => m.key === key) ? f[key] : "");
  // The number is found with and without the #.
  const words = plain(f.q.trim()).replace(/^#(?=\d)/, "");
  const found = tickets.filter(
    (t) =>
      (!words || plain(`${t.number} ${t.title} ${t.site ?? ""} ${t.domain ?? ""} ${t.assignee ?? ""} ${t.labels.join(" ")}`).includes(words)) &&
      (!on("site") || (f.site === GENERAL ? !t.siteId : t.siteId === f.site)) && (!on("status") || t.status === f.status) && (!on("label") || t.labels.includes(f.label)) && (!on("type") || t.type === f.type) && (!on("assignee") || t.assigneeId === f.assignee) && (!on("priority") || t.priority === f.priority),
  );
  const shown = found.filter(show.has);
  // What waits on this person comes first.
  const sorted = show.value === "done" ? shown : [...shown.filter((t) => t.mine.turn), ...shown.filter((t) => !t.mine.turn)];
  const filtered = !!words || chosen.length > 0;
  const query = new URLSearchParams(KEYS.flatMap((k) => (f[k] ? [[k, f[k]]] : []))).toString();
  return (
    <div className="space-y-3">
      <FilterChips label="Which tickets" value={show.value} onChange={(value) => change({ show: value })} options={SHOWS.map((s) => ({ value: s.value, label: s.label, count: found.filter(s.has).length }))} />
      <div className="flex items-center gap-2">
        <div className="relative min-w-0 flex-1">
          <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-2.5 text-hint" />
          <Input type="search" aria-label="Search" placeholder="Title, site, label or number" value={f.q} onChange={(e) => change({ q: e.target.value })} className="ps-9" />
        </div>
        <Popover label="Filters" trigger={<button type="button" className={chipStyle(chosen.length > 0)}><SlidersHorizontal size={14} aria-hidden /> Filters{chosen.length > 0 && <span className="num text-hint">{chosen.length}</span>}</button>}>
          <div className="space-y-3">
            {menus.map((m) => m.options.length > 0 && (
              <div key={m.key} className="space-y-1">
                <p aria-hidden className="type-label text-fg-2">{m.label}</p>
                <SelectMenu label={m.label} value={on(m.key)} onValueChange={(v) => change({ [m.key]: v })} options={[{ value: "", label: m.all }, ...m.options]} className="w-full" />
              </div>
            ))}
            {chosen.length > 0 && <Button variant="ghost" onClick={() => change({ ...NONE, q: f.q })}>Clear the filters</Button>}
          </div>
        </Popover>
      </div>
      {sorted.length ? (
        <ul className="overflow-hidden rounded-card border border-line bg-surface-1">
          {sorted.map((t) => <TicketItem key={t.id} ticket={t} tz={tz} active={t.number === open} query={query && `?${query}`} />)}
        </ul>
      ) : (
        <Empty action={filtered && <Button variant="secondary" onClick={() => change(NONE)}>Clear the filters</Button>}>{filtered ? "No ticket matches these filters." : show.empty}</Empty>
      )}
    </div>
  );
}
