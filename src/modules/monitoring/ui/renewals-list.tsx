"use client";

import { ExternalLink, Search } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import type { RenewalRow } from "@/modules/monitoring/renewals";
import { cn } from "@/ui/cn";
import { FilterBar, useFilters } from "@/ui/filters";
import { formatDate } from "@/ui/format";
import { Button, Empty, Numbers, Table, textLink } from "@/ui/kit";
import { plain } from "@/ui/plain";
import { DaysLeft } from "@/ui/status";
import { RENEWAL_LABELS, SOURCE_LABELS } from "./labels";

interface Option { value: string; label: string }

const NONE = { q: "", kind: "", client: "", owner: "", registrar: "" };
const FIRST = 8;
/** By days left, the most urgent first. */
const GROUPS: { title: string; hint: string; has: (days: number | null) => boolean }[] = [
  { title: "Expired", hint: "Renew these now", has: (d) => d !== null && d <= 0 },
  { title: "This week", hint: "7 days or less", has: (d) => d !== null && d > 0 && d <= 7 },
  { title: "This month", hint: "30 days or less", has: (d) => d !== null && d > 7 && d <= 30 },
  { title: "Later", hint: "More than 30 days", has: (d) => d !== null && d > 30 },
  { title: "Date not known", hint: "Not looked up yet, or the registry doesn't say", has: (d) => d === null },
];

export function RenewalsList({ rows, clients, people, timezone, opensSites }: { rows: RenewalRow[]; clients: Option[]; people: Option[]; timezone: string; opensSites: boolean }) {
  const { values: f, change } = useFilters(["q", "kind", "client", "owner", "registrar"]);
  const [open, setOpen] = useState<string[]>([]);
  const words = plain(f.q.trim());
  const shown = rows.filter(
    (r) =>
      (!words || plain(`${r.name} ${r.site?.name ?? ""} ${r.site?.domain ?? ""} ${r.client ?? ""}`).includes(words)) &&
      (!f.kind || r.kind === f.kind) &&
      (!f.client || r.clientId === f.client) &&
      (!f.owner || !people.length || r.ownerIds.includes(f.owner)) &&
      (!f.registrar || r.registrar?.name === f.registrar),
  );
  const filtered = Object.keys(NONE).some((k) => f[k as keyof typeof NONE]);
  const kinds = (Object.keys(RENEWAL_LABELS) as RenewalRow["kind"][]).filter((k) => rows.some((r) => r.kind === k));
  const registrars = [...new Set(rows.flatMap((r) => r.registrar?.name ?? []))].sort((a, b) => a.localeCompare(b));
  // Clients see neither, so the columns would be empty.
  const [hasOwner, hasCost] = [rows.some((r) => r.owner), rows.some((r) => r.cost)];
  const head = [
    "What", { label: "Site", className: "max-md:hidden" }, "Expires", { label: "Where bought", className: "max-lg:hidden" },
    ...(hasOwner ? [{ label: "Owner", className: "max-xl:hidden" }] : []), ...(hasCost ? [{ label: "Cost", className: "max-md:hidden" }] : []),
  ];
  const href = (r: RenewalRow) => (r.canManage && r.renewalId ? `/renewals/${r.renewalId}` : opensSites && r.site ? `/sites/${r.site.id}/renewals` : null);
  return (
    <div className="space-y-4">
      <FilterBar
        values={f}
        change={change}
        search="Name, site or client"
        onClear={filtered ? () => change(NONE) : undefined}
        menus={[
          { key: "kind", label: "Type", all: "All types", options: kinds.map((k) => ({ value: k, label: RENEWAL_LABELS[k] })) },
          { key: "client", label: "Client", all: "All clients", options: clients },
          { key: "owner", label: "Owner", all: "Any owner", options: people },
          { key: "registrar", label: "Where bought", all: "Bought anywhere", options: registrars.map((r) => ({ value: r, label: r })) },
        ]}
      />
      <p role="status" className="type-hint text-hint"><span className="num">{shown.length}</span>{filtered && <> of <span className="num">{rows.length}</span></>} renewals, the nearest first</p>
      {shown.length ? (
        <Table head={head}>
          {GROUPS.map((g) => {
            const own = shown.filter((r) => g.has(r.daysLeft));
            if (!own.length) return null;
            const all = own.length <= FIRST || open.includes(g.title);
            return [
              <tr key={g.title} className="border-t border-line bg-surface-2">
                <th scope="colgroup" colSpan={head.length} className="px-4 py-2 text-start">
                  <span className="type-label">{g.title} <span className="num text-muted">{own.length}</span></span>
                  <span className="type-hint ms-3 text-hint"><Numbers>{g.hint}</Numbers></span>
                </th>
              </tr>,
              ...(all ? own : own.slice(0, FIRST)).map((r) => {
                const to = href(r);
                return (
                  <tr key={r.key} className="relative">
                    <td className="min-w-42">
                      {to ? <Link href={to} className="type-label wrap-anywhere after:absolute after:inset-0">{r.name}</Link> : <span className="type-label wrap-anywhere">{r.name}</span>}
                      <p className="type-hint text-muted">{RENEWAL_LABELS[r.kind]}</p>
                    </td>
                    <td className="max-md:hidden">{r.site?.name ?? "–"}{r.client && <p className="type-hint text-muted">{r.client}</p>}</td>
                    <td>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                        {r.expiresAt && <span className="num whitespace-nowrap">{formatDate(r.expiresAt, timezone, false)}</span>}
                        {r.daysLeft !== null && <DaysLeft days={r.daysLeft} />}
                      </div>
                      {r.error ? <p className="type-hint mt-1 max-w-56 break-words text-warn-text">{r.error}</p> : r.source ? <p className="type-hint mt-1 text-hint">{SOURCE_LABELS[r.source]}</p> : <span className="text-muted">Not looked up yet</span>}
                    </td>
                    <td className="max-lg:hidden">
                      {r.registrar?.url ? <a href={r.registrar.url} target="_blank" rel="noreferrer" className={cn(textLink, "relative z-10 inline-flex items-center gap-1")}>{r.registrar.name} <ExternalLink size={12} aria-hidden /></a> : (r.registrar?.name ?? "–")}
                    </td>
                    {hasOwner && <td className="max-xl:hidden">{r.owner ?? "–"}</td>}
                    {hasCost && <td className="num whitespace-nowrap max-md:hidden">{r.cost ?? "–"}</td>}
                  </tr>
                );
              }),
              !all && (
                <tr key={`${g.title}+`}>
                  <td colSpan={head.length}><Button variant="ghost" onClick={() => setOpen([...open, g.title])}>Show all {own.length}</Button></td>
                </tr>
              ),
            ];
          })}
        </Table>
      ) : <Empty icon={Search} action={<Button variant="secondary" onClick={() => change(NONE)}>Clear the filters</Button>}>No renewal matches these filters.</Empty>}
    </div>
  );
}
