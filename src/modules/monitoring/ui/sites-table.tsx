"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useState } from "react";
import type { Dashboard } from "@/modules/monitoring/dashboard";
import { SITE_STATUSES } from "@/modules/monitoring/statuses";
import { formatSeconds, shortDuration } from "@/ui/format";
import { Button, Empty, Input, Table } from "@/ui/kit";
import { SelectMenu } from "@/ui/menu";
import { plain } from "@/ui/plain";
import { DaysLeft, StatusBadge as Badge } from "@/ui/status";
import { UptimeBar, UptimeLegend } from "@/ui/uptime";
import { LOOK, STATUS_LABELS } from "./status";

type Site = Dashboard["sites"][number] & { userIds: string[] };
interface Option { value: string; label: string }

const FILTERS = ["q", "status", "client", "user", "registrar", "hosting", "columns"] as const;
type Filters = Record<(typeof FILTERS)[number], string>;
const read = (params: URLSearchParams) => Object.fromEntries(FILTERS.map((f) => [f, params.get(f) ?? ""])) as Filters;

/** All the sites are here already, so the filters answer at once. They are kept in the address. */
export function SitesTable({ sites, dates, clients, people, opensSites }: { sites: Site[]; dates: string[]; clients: Option[]; people: Option[]; opensSites: boolean }) {
  const params = useSearchParams();
  const [f, setF] = useState(() => read(params));
  // "Dashboard" in the menu opens the page without filters.
  const [address, setAddress] = useState(params.toString());
  if (address !== params.toString()) {
    setAddress(params.toString());
    if (!params.size) setF(read(params));
  }
  const change = (next: Partial<Filters>) => {
    const all = { ...f, ...next };
    setF(all);
    const query = new URLSearchParams(Object.entries(all).filter(([, v]) => v)).toString();
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
  };

  const names = (pick: (s: Site) => string | null) => [...new Set(sites.flatMap((s) => pick(s) ?? []))].sort((a, b) => a.localeCompare(b)).map((n) => ({ value: n, label: n }));
  const menus = [
    { key: "status", label: "Status", all: "Any status", options: SITE_STATUSES.filter((s) => f.status === s || sites.some((x) => x.status === s)).map((s) => ({ value: s as string, label: STATUS_LABELS[s] })) },
    { key: "client", label: "Client", all: "All clients", options: clients },
    { key: "user", label: "Assigned to", all: "Anyone", options: people },
    { key: "registrar", label: "Registrar", all: "Any registrar", options: names((s) => s.registrar) },
    { key: "hosting", label: "Hosting", all: "Any host", options: names((s) => s.hosting) },
  ] as const;
  const words = plain(f.q.trim());
  const shown = sites.filter(
    (s) =>
      (!words || plain(`${s.name} ${s.domain} ${s.client ?? ""}`).includes(words)) &&
      (!f.status || s.status === f.status) &&
      (!f.client || s.clientId === f.client) &&
      (!f.user || !people.length || s.userIds.includes(f.user)) &&
      (!f.registrar || s.registrar === f.registrar) &&
      (!f.hosting || s.hosting === f.hosting),
  );
  const filtered = FILTERS.some((k) => k !== "columns" && f[k]);
  const clear = () => change({ q: "", status: "", client: "", user: "", registrar: "", hosting: "" });
  const showRegistrar = f.columns === "registrar";

  return (
    <section aria-labelledby="sites" className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <h2 id="sites" className="type-heading">Sites</h2>
        <p role="status" className="type-hint text-hint"><span className="num">{shown.length}</span>{filtered && <> of <span className="num">{sites.length}</span></>} sites, problems first</p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-56">
          <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-2.5 text-hint" />
          <Input type="search" aria-label="Search sites" placeholder="Site, domain or client" value={f.q} onChange={(e) => change({ q: e.target.value })} className="ps-9" />
        </div>
        {menus.map((m) => m.options.length > 0 && (
          <SelectMenu key={m.key} label={m.label} value={f[m.key]} onValueChange={(v) => change({ [m.key]: v })} options={[{ value: "", label: m.all }, ...m.options]} className={f[m.key] ? "border-brand" : undefined} />
        ))}
        <label className="type-label flex h-9 items-center gap-2 text-muted">
          <input type="checkbox" checked={showRegistrar} onChange={(e) => change({ columns: e.target.checked ? "registrar" : "" })} /> Registrar column
        </label>
        {filtered && <Button variant="ghost" onClick={clear}>Clear</Button>}
      </div>
      {shown.length ? (
        <>
          <Table
            head={[
              "Site", { label: "Client", className: "max-xl:hidden" }, "Status", { label: "Last 90 days", className: "max-lg:hidden" },
              { label: "Average load time", className: "max-md:hidden" }, "Domain", "SSL", ...(showRegistrar ? ["Registrar"] : []),
            ]}
          >
            {shown.map((s) => (
              // Whole pixels for each of the 90 days (1 or 2, and 1 between them), or the bars look uneven.
              // The link covers the row, so a click anywhere opens the site.
              <tr key={s.id} className="relative">
                <td className="min-w-40">
                  {opensSites ? <Link href={`/sites/${s.id}/monitoring`} className="type-label after:absolute after:inset-0">{s.name}</Link> : <span className="type-label">{s.name}</span>}
                  <div className="type-hint text-muted">{s.domain}</div>
                </td>
                <td className="text-fg-2 max-xl:hidden">{s.client ?? "–"}</td>
                <td><Badge status={s.onlySlow && s.status === "warning" ? "slow" : LOOK[s.status]} detail={s.downFor === null ? undefined : shortDuration(s.downFor)} /></td>
                <td className="max-lg:hidden"><UptimeBar days={s.days.map((status, i) => ({ date: dates[i]!, status }))} className="z-10 w-[179px] xl:w-[269px]" /></td>
                <td className="num whitespace-nowrap max-md:hidden">{formatSeconds(s.loadMs)}</td>
                <td><DaysLeft days={s.domainDays} /></td>
                <td><DaysLeft days={s.sslDays} /></td>
                {showRegistrar && <td className="whitespace-nowrap">{s.registrar ?? "–"}</td>}
              </tr>
            ))}
          </Table>
          <UptimeLegend className="max-lg:hidden" />
        </>
      ) : (
        <Empty icon={Search} action={<Button variant="secondary" onClick={clear}>Clear the filters</Button>}>No site matches these filters.</Empty>
      )}
    </section>
  );
}
