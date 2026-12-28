"use client";

import { ArrowDown, ArrowUpDown, Columns3, Search, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { LIFECYCLE_LABELS } from "@/core/sites/constants";
import type { SitesList } from "@/modules/monitoring/sites-list";
import { chipStyle } from "@/ui/chip";
import { cn } from "@/ui/cn";
import { FilterChips, ListCount, useFilters } from "@/ui/filters";
import { formatSeconds } from "@/ui/format";
import { Avatar, Button, Empty, Input, Numbers, Table } from "@/ui/kit";
import { CheckMenu, Popover, SelectMenu } from "@/ui/menu";
import { plain } from "@/ui/plain";
import { SiteIcon } from "@/ui/site-icon";
import { DaysLeft } from "@/ui/status";
import { Tooltip } from "@/ui/tooltip";
import { isQuiet } from "../statuses";
import { QuickView } from "./quick-view";
import { SiteBadge } from "./status";

export type Site = SitesList["sites"][number];
type Show = "" | "problems" | "expiring" | "not_live";

const NONE = { q: "", status: "", client: "", user: "", registrar: "", hosting: "", stage: "", noaccess: "", tickets: "", sort: "" };
const KEYS = ["q", "status", "client", "user", "registrar", "hosting", "stage", "noaccess", "tickets", "sort", "columns", "site"] as const;
const COLUMNS = [["registrar", "Registrar"], ["hosting", "Host"], ["worked", "Last worked on"]] as const;

const SHOWS: { value: Show; label: string; has: (s: Site) => boolean }[] = [
  { value: "", label: "All", has: () => true },
  { value: "problems", label: "Problems", has: (s) => ["down", "critical", "warning", "blocked"].includes(s.status) },
  { value: "expiring", label: "Expiring ≤30d", has: (s) => s.next !== null && s.next.days <= 30 },
  { value: "not_live", label: "Not live", has: (s) => isQuiet(s.status) },
];
/** Old links have one status: "down", "warning". Those are all problems now, and "paused" is one way not to be live. */
const showOf = (status: string): Show => SHOWS.find((s) => s.value === status)?.value ?? (["down", "critical", "warning", "blocked"].includes(status) ? "problems" : status === "paused" ? "not_live" : "");

const STAGE_OPTIONS = (["live", "building", "coming_soon", "paused"] as const).map((value) => ({ value: value as string, label: LIFECYCLE_LABELS[value] }));
const stageOf = (s: Site) => (isQuiet(s.status) ? s.status : "live");

/** The words of the accounts module, for what it says about each site. */
const ACCESS_OPTIONS = [["registrar", "Domain"], ["hosting", "Hosting"], ["dns", "DNS"], ["email_hosting", "Email hosting"], ["other", "Other accounts"]].map(([value, label]) => ({ value: value!, label: label! }));

const byLabel = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
const choices = (pairs: (readonly [string, string])[]) => [...new Map(pairs)].map(([value, label]) => ({ value, label })).sort(byLabel);

/** Made by the tickets module: this one only sorts and filters by it. */
export interface TicketCell { total: number; urgent: number; types: string[]; badges: ReactNode }

export const rowId = (siteId: string) => `site-${siteId}`;

export function SitesTable({ sites, dates, worked, noAccess, tickets, ticketTypes }: { sites: Site[]; /** The open ones, by site. Null for people who don't see them. */ tickets: Record<string, TicketCell> | null; ticketTypes: { value: string; label: string }[]; dates: string[]; /** What we can't get into, by site. */ noAccess: Record<string, string[]>; /** When each site was last worked on. Null for people who don't see that. */ worked: Record<string, { text: string; exact: string }> | null }) {
  const { values: f, change } = useFilters(KEYS);
  const show = showOf(f.status);
  const name = (pick: (s: Site) => string | null) => choices(sites.flatMap((s) => { const n = pick(s); return n ? [[n, n] as const] : []; }));
  const menus = [
    { key: "client", label: "Client", all: "All clients", options: choices(sites.flatMap((s) => (s.clientId && s.client ? [[s.clientId, s.client] as const] : []))) },
    { key: "user", label: "Team", all: "Anyone", options: choices(sites.flatMap((s) => (s.team ?? []).map((t) => [t.id, t.name] as const))) },
    { key: "registrar", label: "Registrar", all: "Any registrar", options: name((s) => s.registrar) },
    { key: "hosting", label: "Host", all: "Any host", options: name((s) => s.hosting) },
    { key: "stage", label: "Stage", all: "Any stage", options: STAGE_OPTIONS.filter((o) => sites.some((s) => stageOf(s) === o.value)) },
    { key: "noaccess", label: "We don't have access to", all: "Any site", options: ACCESS_OPTIONS.filter((o) => sites.some((s) => noAccess[s.id]?.includes(o.value))) },
    { key: "tickets", label: "Open tickets", all: "Any site", options: tickets && Object.keys(tickets).length ? [{ value: "open", label: "Has open tickets" }, ...ticketTypes.filter((t) => Object.values(tickets).some((x) => x.types.includes(t.value)))] : [] },
  ] as const;
  // A name that is not on the list any more, from an old link, would hide everything without a way to see why.
  const chosen = menus.filter((m) => m.options.some((o) => o.value === f[m.key]));
  const on = (key: (typeof menus)[number]["key"]) => (chosen.some((m) => m.key === key) ? f[key] : "");
  const words = plain(f.q.trim());
  const found = sites.filter(
    (s) =>
      (!words || plain(`${s.name} ${s.domain} ${s.client ?? ""} ${s.registrar ?? ""}`).includes(words)) &&
      (!on("client") || s.clientId === f.client) &&
      (!on("user") || !!s.team?.some((t) => t.id === f.user)) &&
      (!on("registrar") || s.registrar === f.registrar) &&
      (!on("hosting") || s.hosting === f.hosting) &&
      (!on("stage") || stageOf(s) === f.stage) &&
      (!on("noaccess") || !!noAccess[s.id]?.includes(f.noaccess)) &&
      (!on("tickets") || (f.tickets === "open" ? !!tickets?.[s.id] : !!tickets?.[s.id]?.types.includes(f.tickets))),
  );
  // Otherwise the problems come first, as the list is made.
  if (f.sort === "tickets" && tickets) found.sort((a, b) => (tickets[b.id]?.urgent ?? 0) - (tickets[a.id]?.urgent ?? 0) || (tickets[b.id]?.total ?? 0) - (tickets[a.id]?.total ?? 0));
  const shown = found.filter(SHOWS.find((s) => s.value === show)!.has);
  const offered = COLUMNS.filter(([key]) => key !== "worked" || worked);
  const columns = offered.filter(([key]) => f.columns.split(",").includes(key));
  const seesTeam = sites.some((s) => s.team !== null);
  const open = sites.find((s) => s.id === f.site) ?? null;
  const move = (by: 1 | -1) => {
    const at = shown.findIndex((s) => s.id === open?.id);
    const next = at < 0 ? shown[0] : shown[at + by];
    if (!next) return;
    change({ site: next.id });
    document.getElementById(rowId(next.id))?.scrollIntoView({ block: "nearest" });
  };

  return (
    <div className="space-y-4">
      <FilterChips
        label="Which sites" value={show} onChange={(status) => change({ status })}
        options={SHOWS.map((s) => ({ value: s.value, label: s.label, count: found.filter(s.has).length }))}
      >
        <Popover
          label="Filters"
          trigger={<button type="button" className={chipStyle(chosen.length > 0)}><SlidersHorizontal size={14} aria-hidden /> Filters{chosen.length > 0 && <span className="num text-hint">{chosen.length}</span>}</button>}
        >
          <div className="space-y-3">
            {menus.map((m) => m.options.length > 0 && (
              <div key={m.key} className="space-y-1">
                <p aria-hidden className="type-label text-fg-2">{m.label}</p>
                <SelectMenu label={m.label} value={on(m.key)} onValueChange={(v) => change({ [m.key]: v })} options={[{ value: "", label: m.all }, ...m.options]} className="w-full min-w-0 [&>span:first-child]:truncate" />
              </div>
            ))}
            {chosen.length > 0 && <Button variant="ghost" onClick={() => change({ client: "", user: "", registrar: "", hosting: "", stage: "", noaccess: "", tickets: "" })}>Clear the filters</Button>}
          </div>
        </Popover>
      </FilterChips>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-2.5 text-hint" />
          <Input type="search" aria-label="Search" placeholder="Site, domain, client or registrar" value={f.q} onChange={(e) => change({ q: e.target.value })} className="ps-9" />
        </div>
        <ListCount shown={shown.length} total={sites.length} one="site" note={f.sort === "tickets" ? ", open tickets first" : ", problems first"} />
        <div className="ms-auto max-lg:hidden">
          <CheckMenu
            trigger={<Button variant="ghost"><Columns3 /> Columns</Button>}
            items={offered.map(([key, label]) => ({
              label, checked: columns.some(([k]) => k === key),
              onChange: (checked) => change({ columns: offered.map(([k]) => k).filter((k) => (k === key ? checked : columns.some(([c]) => c === k))).join(",") }),
            }))}
          />
        </div>
      </div>
      {shown.length ? (
        <Table
          head={[
            "Site", "What's going on",
            ...(tickets ? [{ label: <button type="button" aria-pressed={f.sort === "tickets"} title="Sort by open tickets" onClick={() => change({ sort: f.sort === "tickets" ? "" : "tickets" })} className="inline-flex items-center gap-1 rounded-control hover:text-fg aria-pressed:text-fg">Open tickets {f.sort === "tickets" ? <ArrowDown size={14} aria-hidden /> : <ArrowUpDown size={14} aria-hidden />}</button>, className: "max-md:hidden" }] : []),
            { label: "Load", className: "max-md:hidden" }, { label: "Next to expire", className: "max-sm:hidden" },
            ...columns.map(([, label]) => ({ label, className: "max-lg:hidden" })), ...(seesTeam ? [{ label: "Team", className: "max-md:hidden" }] : []),
          ]}
        >
          {shown.map((s) => (
            // The link covers the row. A plain click opens the quick view, any other way to open a link opens the page.
            <tr key={s.id} className={cn("relative", open?.id === s.id && "bg-surface-3")}>
              <td className="min-w-48">
                <div className="flex items-start gap-3 max-sm:gap-2">
                  <SiteIcon name={s.name} src={s.icon} />
                  <div className="min-w-0">
                    <Link
                      id={rowId(s.id)} href={`/sites/${s.id}`} prefetch={false} aria-current={open?.id === s.id || undefined}
                      onClick={(e) => {
                        if (e.ctrlKey || e.metaKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        change({ site: s.id });
                      }}
                      className="type-label wrap-anywhere after:absolute after:inset-0"
                    >
                      {s.name}
                    </Link>
                    {tickets?.[s.id] && <div className="my-1 md:hidden">{tickets[s.id]!.badges}</div>}
                    <div className="type-hint wrap-anywhere text-muted">{s.domain}{s.client && <><span className="max-sm:hidden"> · </span><span className="max-sm:block">{s.client}</span></>}</div>
                  </div>
                </div>
              </td>
              <td className="max-sm:max-w-40">
                <SiteBadge {...s} />
                {(s.reason || s.status === "up") && <p className="type-hint mt-1 line-clamp-2 max-w-72 break-words text-muted"><Numbers>{s.reason ?? "All good"}</Numbers></p>}
              </td>
              {tickets && <td className="max-w-56 max-md:hidden">{tickets[s.id]?.badges ?? <span className="text-muted">–</span>}</td>}
              <td className="num whitespace-nowrap max-md:hidden">{formatSeconds(s.loadMs)}</td>
              <td className="max-sm:hidden">{s.next ? <DaysLeft days={s.next.days} name={s.next.label} /> : <span className="text-muted">–</span>}</td>
              {columns.map(([key]) => <td key={key} className="max-w-44 min-w-28 break-words text-fg-2 max-lg:hidden">{key === "worked" ? <span title={worked?.[s.id]?.exact}><Numbers>{worked?.[s.id]?.text ?? "Never"}</Numbers></span> : (s[key] ?? "–")}</td>)}
              {seesTeam && <td className="max-md:hidden"><Team people={s.team ?? []} /></td>}
            </tr>
          ))}
        </Table>
      ) : (
        <Empty icon={Search} action={<Button variant="secondary" onClick={() => change(NONE)}>Clear the filters</Button>}>No site matches these filters.</Empty>
      )}
      <QuickView site={open} dates={dates} onClose={() => change({ site: "" })} onMove={move} />
    </div>
  );
}

const FACES = 3;

/** Initials, with the names in the tooltip. */
function Team({ people }: { people: { id: string; name: string }[] }) {
  if (!people.length) return <span className="text-muted">–</span>;
  const names = people.map((p) => p.name).join(", ");
  return (
    <Tooltip content={names}>
      <span tabIndex={0} role="img" aria-label={names} className="relative z-10 inline-flex items-center rounded-full">
        {people.slice(0, FACES).map((p, i) => <span key={p.id} className={cn(i > 0 && "-ms-2")}><Avatar name={p.name} /></span>)}
        {people.length > FACES && <span className="num type-hint ms-1 text-muted">+{people.length - FACES}</span>}
      </span>
    </Tooltip>
  );
}
