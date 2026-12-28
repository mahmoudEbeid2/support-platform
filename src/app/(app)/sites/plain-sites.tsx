"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { LIFECYCLE_LABELS, lifecycleOf, type Stage } from "@/core/sites/constants";
import { FilterBar, useFilters } from "@/ui/filters";
import { Badge, Empty, Table } from "@/ui/kit";
import { plain } from "@/ui/plain";
import { platformName } from "@/ui/platform";
import { LifecycleBadge } from "@/ui/lifecycle";

interface Site { id: string; name: string; domain: string; client: string | null; status: "active" | "paused"; stage: Stage; platform: "wordpress" | "other" | null; hasWoocommerce: boolean }

/** Sites without anything about their checks: the archived ones, and for people who don't see the monitoring. */
export function PlainSites({ sites, archived, tickets }: { sites: Site[]; archived: boolean; tickets?: Record<string, { badges: ReactNode }> | null }) {
  const { values: f, change } = useFilters(["q", "client", "status"]);
  const status = archived ? "" : f.status;
  const words = plain(f.q.trim());
  const shown = sites.filter((s) => (!words || plain(`${s.name} ${s.domain} ${s.client ?? ""}`).includes(words)) && (!f.client || s.client === f.client) && (!status || lifecycleOf(s) === status));
  const clients = [...new Set(sites.flatMap((s) => s.client ?? []))].sort((a, b) => a.localeCompare(b)).map((c) => ({ value: c, label: c }));
  return (
    <div className="space-y-4">
      <FilterBar
        values={f}
        change={change}
        search="Site, domain or client"
        onClear={f.q || f.client || status ? () => change({ q: "", client: "", ...(!archived && { status: "" }) }) : undefined}
        menus={[
          { key: "client", label: "Client", all: "All clients", options: clients },
          { key: "status", label: "Status", all: "Any status", options: archived ? [] : (["live", "building", "coming_soon", "paused"] as const).map((value) => ({ value, label: LIFECYCLE_LABELS[value] })) },
        ]}
      />
      {shown.length ? (
        <Table head={["Site", "Client", "Platform", ...(tickets ? ["Open tickets"] : []), "Status"]}>
          {shown.map((s) => (
            <tr key={s.id} className="relative">
              <td>
                <Link href={`/sites/${s.id}`} className="type-label after:absolute after:inset-0">{s.name}</Link>
                <div className="type-hint text-muted">{s.domain}</div>
              </td>
              <td className="text-fg-2">{s.client ?? "–"}</td>
              <td className="text-fg-2">{platformName(s)}</td>
              {tickets && <td>{tickets[s.id]?.badges ?? <span className="text-muted">–</span>}</td>}
              <td>{archived ? <Badge tone="off">Archived</Badge> : <LifecycleBadge site={s} />}</td>
            </tr>
          ))}
        </Table>
      ) : <Empty icon={Search}>No site matches these filters.</Empty>}
    </div>
  );
}
