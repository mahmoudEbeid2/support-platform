"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import type { SitesList } from "@/modules/monitoring/sites-list";
import { SITE_STATUSES } from "@/modules/monitoring/statuses";
import { cn } from "@/ui/cn";
import { FilterBar, ListCount, useFilters } from "@/ui/filters";
import { formatSeconds } from "@/ui/format";
import { Button, Empty, Numbers, Table } from "@/ui/kit";
import { plain } from "@/ui/plain";
import { PlatformIcon } from "@/ui/platform";
import { DaysLeft } from "@/ui/status";
import { UptimeBar, UptimeLegend } from "@/ui/uptime";
import { SiteBadge, STATUS_LABELS } from "./status";

type Site = SitesList["sites"][number];
interface Option { value: string; label: string }

const NONE = { q: "", status: "", client: "", user: "", registrar: "", hosting: "" };
const FILTERS = ["q", "status", "client", "user", "registrar", "hosting", "columns"] as const;

export function SitesTable({ sites, dates, clients, people }: { sites: Site[]; dates: string[]; clients: Option[]; people: Option[] }) {
  const { values: f, change } = useFilters(FILTERS);
  // Old links can say "active", which was every site that isn't paused.
  const status = SITE_STATUSES.find((s) => s === f.status) ?? "";
  const names = (pick: (s: Site) => string | null) => [...new Set(sites.flatMap((s) => pick(s) ?? []))].sort((a, b) => a.localeCompare(b)).map((n) => ({ value: n, label: n }));
  const words = plain(f.q.trim());
  const shown = sites.filter(
    (s) =>
      (!words || plain(`${s.name} ${s.domain} ${s.client ?? ""}`).includes(words)) &&
      (!status || s.status === status) &&
      (!f.client || s.clientId === f.client) &&
      (!f.user || !people.length || s.userIds.includes(f.user)) &&
      (!f.registrar || s.registrar === f.registrar) &&
      (!f.hosting || s.hosting === f.hosting),
  );
  const filtered = !!(f.q || status || f.client || f.user || f.registrar || f.hosting);
  const showRegistrar = f.columns === "registrar";
  // It makes room for the registrar, so nothing is cut off on a laptop.
  const loadTime = showRegistrar ? "max-2xl:hidden" : "max-md:hidden";

  return (
    <div className="space-y-4">
      <FilterBar
        values={{ ...f, status }}
        change={change}
        search="Site, domain or client"
        onClear={filtered ? () => change(NONE) : undefined}
        menus={[
          { key: "status", label: "Status", all: "Any status", options: SITE_STATUSES.filter((s) => status === s || sites.some((x) => x.status === s)).map((s) => ({ value: s, label: STATUS_LABELS[s] })) },
          { key: "client", label: "Client", all: "All clients", options: clients },
          { key: "user", label: "Assigned to", all: "Anyone", options: people },
          { key: "registrar", label: "Registrar", all: "Any registrar", options: names((s) => s.registrar) },
          { key: "hosting", label: "Hosting", all: "Any host", options: names((s) => s.hosting) },
        ]}
      >
        <label className="type-label flex h-9 items-center gap-2 text-muted">
          <input type="checkbox" checked={showRegistrar} onChange={(e) => change({ columns: e.target.checked ? "registrar" : "" })} /> Registrar column
        </label>
      </FilterBar>
      <ListCount shown={shown.length} total={sites.length} one="site" note=", problems first" />
      {shown.length ? (
        <>
          <Table
            head={[
              "Site", { label: "Client", className: "max-xl:hidden" }, ...(showRegistrar ? ["Registrar"] : []), "Status", { label: "Last 90 days", className: "max-lg:hidden" },
              { label: "Average load time", className: loadTime }, "Domain", "SSL",
            ]}
          >
            {shown.map((s) => (
              // Whole pixels for each of the 90 days (1 or 2, and 1 between them), or the bars look uneven.
              // The link covers the row, so a click anywhere opens the site.
              <tr key={s.id} className="relative">
                <td className="min-w-40">
                  <Link href={`/sites/${s.id}`} className="type-label after:absolute after:inset-0">{s.name}</Link>
                  <div className="type-hint flex items-center gap-1.5 text-muted">{s.platform && <PlatformIcon platform={s.platform} hasWoocommerce={s.hasWoocommerce} />}{s.domain}</div>
                </td>
                <td className="text-fg-2 max-xl:hidden">{s.client ?? "–"}</td>
                {showRegistrar && <td className="max-w-44 break-words">{s.registrar ?? "–"}</td>}
                <td>
                  <SiteBadge {...s} />
                  {s.reason && <p className="type-hint mt-1 max-w-44 break-words text-muted"><Numbers>{s.reason}</Numbers></p>}
                </td>
                <td className="max-lg:hidden"><UptimeBar days={s.days.map((d, i) => ({ date: dates[i]!, status: d }))} className={cn("z-10 w-[179px]", !showRegistrar && "xl:w-[269px]")} /></td>
                <td className={cn("num whitespace-nowrap", loadTime)}>{formatSeconds(s.loadMs)}</td>
                <td><DaysLeft days={s.domainDays} /></td>
                <td><DaysLeft days={s.sslDays} /></td>
              </tr>
            ))}
          </Table>
          <UptimeLegend className="max-lg:hidden" />
        </>
      ) : (
        <Empty icon={Search} action={<Button variant="secondary" onClick={() => change(NONE)}>Clear the filters</Button>}>No site matches these filters.</Empty>
      )}
    </div>
  );
}
