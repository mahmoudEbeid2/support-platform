"use client";

import { Search } from "lucide-react";
import Link from "next/link";
import type { SiteLook } from "@/modules/monitoring/site-status";
import { SiteBadge } from "@/modules/monitoring/ui/status";
import { FilterBar, useFilters } from "@/ui/filters";
import { Badge, Button, Empty, Table } from "@/ui/kit";
import { plain } from "@/ui/plain";
import { PlatformIcon } from "@/ui/platform";

export interface ClientRow {
  id: string;
  name: string;
  contactEmail: string | null;
  sites: number;
  /** What its sites are built with, each kind once. */
  platforms: { platform: "wordpress" | "other" | null; hasWoocommerce: boolean }[];
  /** The site with the worst status. Null: no sites, or this person doesn't see the checks. */
  worst: (Pick<SiteLook, "status" | "label" | "onlySlow"> & { downFor: number | null }) | null;
  problems: number;
}

const NONE = { q: "", status: "" };

export function ClientsTable({ clients, monitored }: { clients: ClientRow[]; monitored: boolean }) {
  const { values: f, change } = useFilters(["q", "status"]);
  const words = plain(f.q.trim());
  const shown = clients.filter(
    (c) =>
      (!words || plain(`${c.name} ${c.contactEmail ?? ""}`).includes(words)) &&
      (!f.status || (f.status === "problems" ? c.problems > 0 : f.status === "fine" ? c.sites > 0 && !c.problems : !c.sites)),
  );
  const filtered = !!(f.q || f.status);
  return (
    <div className="space-y-4">
      <FilterBar
        values={f}
        change={change}
        search="Client or email"
        onClear={filtered ? () => change(NONE) : undefined}
        menus={[{ key: "status", label: "Status", all: "Any status", options: [...(monitored ? [{ value: "problems", label: "With problems" }, { value: "fine", label: "No problems" }] : []), { value: "empty", label: "Without sites" }] }]}
      />
      <p role="status" className="type-hint text-hint"><span className="num">{shown.length}</span>{filtered && <> of <span className="num">{clients.length}</span></>} clients</p>
      {shown.length ? (
        <Table head={["Client", { label: "Contact", className: "max-md:hidden" }, "Sites", { label: "Built with", className: "max-sm:hidden" }, ...(monitored ? ["Status"] : [])]}>
          {shown.map((c) => (
            <tr key={c.id} className="relative">
              <td>
                <Link href={`/clients/${c.id}`} className="type-label after:absolute after:inset-0">{c.name}</Link>
                {c.contactEmail && <p className="type-hint wrap-anywhere text-muted md:hidden">{c.contactEmail}</p>}
              </td>
              <td className="wrap-anywhere text-fg-2 max-md:hidden">{c.contactEmail ?? "–"}</td>
              <td className="num">{c.sites}</td>
              <td className="max-sm:hidden"><div className="flex flex-wrap gap-3">{c.platforms.length ? c.platforms.map((p) => <PlatformIcon key={`${p.platform}${p.hasWoocommerce}`} {...p} />) : "–"}</div></td>
              {monitored && (
                <td>
                  {c.worst ? <SiteBadge {...c.worst} /> : <Badge tone="off">No sites</Badge>}
                  {c.problems > 1 && <p className="type-hint mt-1 text-muted"><span className="num">{c.problems}</span> sites with problems</p>}
                </td>
              )}
            </tr>
          ))}
        </Table>
      ) : <Empty icon={Search} action={<Button variant="secondary" onClick={() => change(NONE)}>Clear the filters</Button>}>No client matches these filters.</Empty>}
    </div>
  );
}
