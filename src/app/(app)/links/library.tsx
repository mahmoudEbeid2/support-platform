"use client";

import { ExternalLink, Pin } from "lucide-react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { LINK_KIND_LABELS, LINK_KINDS, LINK_STATUS_LABELS, type LinkKind } from "@/modules/links/constants";
import type { LinkView } from "@/modules/links/service";
import { SOURCE_INFO, type SourceKey } from "@/modules/links/source";
import { HealthBadge, LinkPicture, PrivateBadge, StatusBadge, versionLine } from "@/modules/links/ui/parts";
import { cn } from "@/ui/cn";
import { FilterBar, FilterChips, ListCount, useFilters } from "@/ui/filters";
import { Badge, Button, Empty, Numbers } from "@/ui/kit";
import { plain } from "@/ui/plain";

/** The address with this link open, and the filters as they are. */
function useOpen() {
  const [path, params] = [usePathname(), useSearchParams()];
  return (id: string) => {
    const q = new URLSearchParams(params);
    q.set("open", id);
    return `${path}?${q}`;
  };
}

/** The ones people look for first. */
export function PinnedLinks({ links, tz }: { links: LinkView[]; tz: string }) {
  const open = useOpen();
  return (
    <ul className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {links.map((l) => (
        <li key={l.id} className="relative flex min-w-0 flex-col gap-3 rounded-card border border-line bg-surface-1 p-4 hover:border-line-strong">
          <LinkPicture id={l.thumb} kind={l.type} className={cn("h-28 w-full", !l.thumb && "max-sm:hidden")} />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="type-hint flex items-center gap-1 text-muted">{l.isPinned && <Pin size={12} aria-label="Pinned" />}{l.type === "design" ? "Current design" : LINK_KIND_LABELS[l.type]} · {SOURCE_INFO[l.source].label}</p>
            <h3 className="type-label"><Link href={open(l.id)} scroll={false} dir="auto" className="block wrap-anywhere after:absolute after:inset-0 after:rounded-card">{l.name}</Link></h3>
            <p className="type-hint text-hint"><Numbers>{versionLine(l.version, tz)}</Numbers></p>
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="flex flex-wrap gap-1">{l.waiting || l.status !== "current" ? <StatusBadge status={l.status} waiting={l.waiting} /> : <HealthBadge health={l.health} />}</span>
            <a href={l.url} target="_blank" rel="noreferrer" aria-label={`Open ${l.name}`} title="Open" className="relative z-10 rounded-control p-2 text-muted hover:bg-surface-3 hover:text-fg"><ExternalLink size={16} aria-hidden /></a>
          </div>
        </li>
      ))}
    </ul>
  );
}

const KINDS = ["", ...LINK_KINDS, "archived"] as const;

/** All links with filters. `all`: of every site, so it has more of them. */
export function LinkLibrary({ links, tz, all }: { links: LinkView[]; tz: string; all?: boolean }) {
  const { values: f, change } = useFilters(["q", "type", "site", "status", "source"]);
  const open = useOpen();
  const inKind = (l: LinkView, kind: string) => (kind === "archived" ? l.status === "archived" : l.status !== "archived" && (!kind || l.type === kind));
  const words = plain(f.q.trim());
  const found = links.filter((l) =>
    (!words || plain(`${l.name} ${l.version.note} ${l.url} ${l.site?.name ?? ""} ${l.site?.domain ?? ""}`).includes(words)) &&
    (!f.site || (l.siteId ?? "none") === f.site) && (!f.source || l.source === f.source) && (!f.status || (f.status === "broken" ? l.health === "broken" : f.status === "in_review" ? !!l.waiting || l.status === "in_review" : l.status === f.status)));
  const shown = found.filter((l) => inKind(l, f.type));
  const sites = [...new Map(links.flatMap((l) => (l.site ? [[l.site.id, l.site.name] as const] : []))).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  const sources = [...new Set(links.map((l) => l.source))];
  const filtered = !!(f.q || f.site || f.status || f.source || f.type);
  const clear = () => change({ q: "", type: "", site: "", status: "", source: "" });
  return (
    <div className="space-y-4">
      <FilterChips label="Type" value={f.type as (typeof KINDS)[number]} onChange={(type) => change({ type })} options={KINDS.map((value) => ({ value, label: value === "" ? "All" : value === "archived" ? LINK_STATUS_LABELS.archived : LINK_KIND_LABELS[value as LinkKind], count: found.filter((l) => inKind(l, value)).length }))} />
      {(all || links.length > 8) && (
        <FilterBar
          values={f} change={change} search={all ? "Name, note or site" : "Name or note"} onClear={filtered ? clear : undefined}
          menus={all ? [
            { key: "site", label: "Site", all: "All sites", options: [...(links.some((l) => !l.site) ? [{ value: "none", label: "Without a site" }] : []), ...sites.map(([value, label]) => ({ value, label }))] },
            { key: "status", label: "Status", all: "Any status", options: [{ value: "current", label: LINK_STATUS_LABELS.current }, { value: "in_review", label: LINK_STATUS_LABELS.in_review }, { value: "broken", label: "Doesn't open" }] },
            { key: "source", label: "Source", all: "All sources", options: sources.map((s: SourceKey) => ({ value: s, label: SOURCE_INFO[s].label })) },
          ] : []}
        />
      )}
      <ListCount shown={shown.length} total={links.length} one="link" />
      {shown.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface-1">
          {shown.map((l) => (
            <li key={l.id} className="relative flex items-center gap-3 p-3 hover:bg-surface-3">
              <LinkPicture id={l.thumb} kind={l.type} className="h-12 w-16" />
              <div className="min-w-0 flex-1 space-y-0.5">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <Link id={`link-${l.id}`} href={open(l.id)} scroll={false} dir="auto" className="type-label wrap-anywhere after:absolute after:inset-0">{l.name}</Link>
                  <StatusBadge status={l.status} waiting={l.waiting} />{l.private && <PrivateBadge />}{l.health === "broken" && l.status !== "archived" && <HealthBadge health="broken" />}
                </div>
                <p className="type-hint truncate text-muted"><Numbers>{[all && (l.site?.name ?? "All sites"), LINK_KIND_LABELS[l.type], SOURCE_INFO[l.source].label, versionLine(l.version, tz)].filter(Boolean).join(" · ")}</Numbers></p>
                {l.version.note && <p dir="auto" className="type-hint truncate text-hint">{l.version.note}</p>}
              </div>
              {l.isPinned && <Badge icon={Pin} className="max-sm:hidden">Pinned</Badge>}
              <a href={l.url} target="_blank" rel="noreferrer" aria-label={`Open ${l.name}`} title="Open" className="relative z-10 rounded-control p-2 text-muted hover:bg-surface-2 hover:text-fg"><ExternalLink size={16} aria-hidden /></a>
            </li>
          ))}
        </ul>
      ) : <Empty action={filtered && <Button variant="secondary" onClick={clear}>Clear the filters</Button>}>No link matches.</Empty>}
    </div>
  );
}
