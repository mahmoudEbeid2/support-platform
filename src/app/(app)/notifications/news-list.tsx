"use client";

import { Bell, CheckCheck, Search } from "lucide-react";
import { useState } from "react";
import { markAllReadAction } from "@/core/inbox/actions";
import type { InboxItem } from "@/core/inbox/service";
import { CATEGORY_LABELS, NEWS_CATEGORIES } from "@/core/notifications/categories";
import { FilterBar, FilterChips, ListCount, useFilters } from "@/ui/filters";
import { useAction } from "@/ui/form";
import { NewsItem } from "@/ui/inbox";
import { Button, Empty } from "@/ui/kit";
import { plain } from "@/ui/plain";

const NONE = { q: "", about: "", site: "", show: "" };

export function NewsList({ items, most }: { items: InboxItem[]; most: number }) {
  const { values: f, change } = useFilters(["q", "about", "site", "show"]);
  const [pending, run] = useAction();
  // Read here, before the server has answered.
  const [changed, setChanged] = useState<Record<string, Partial<InboxItem>>>({});
  const all = items.map((i) => ({ ...i, ...changed[i.id] }));
  const words = plain(f.q.trim());
  const base = all.filter((i) => (!words || plain(`${i.title} ${i.body} ${i.site ?? ""}`).includes(words)) && (!f.about || (f.about === "mentions" ? i.kind === "mention" : i.category === f.about)) && (!f.site || i.siteId === f.site));
  const unread = base.filter((i) => i.unread);
  const shown = f.show === "unread" ? unread : base;
  const sites = [...new Map(all.flatMap((i) => (i.siteId && i.site ? [[i.siteId, i.site] as const] : []))).entries()].sort((a, b) => a[1].localeCompare(b[1]));
  if (!items.length) return <Empty icon={Bell}>Nothing yet. News for you will show here.</Empty>;
  return (
    <div className="max-w-4xl space-y-4">
      <FilterBar
        values={f} change={change} search="Title, text or site" onClear={f.q || f.about || f.site || f.show ? () => change(NONE) : undefined}
        menus={[
          { key: "about", label: "About", all: "About anything", options: [...NEWS_CATEGORIES.filter((c) => all.some((i) => i.category === c)).map((c) => ({ value: c as string, label: CATEGORY_LABELS[c].label })), ...(all.some((i) => i.kind === "mention") ? [{ value: "mentions", label: "Mentions" }] : [])] },
          { key: "site", label: "Site", all: "All sites", options: sites.map(([value, label]) => ({ value, label })) },
        ]}
      />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <FilterChips label="Show" value={f.show} onChange={(show) => change({ show })} options={[{ value: "", label: "All", count: base.length }, { value: "unread", label: "Unread", count: unread.length }]} />
        {all.some((i) => i.unread) && (
          <Button variant="ghost" disabled={pending} onClick={() => run(async () => {
            const done = await markAllReadAction();
            setChanged(Object.fromEntries(all.map((i) => [i.id, { ...changed[i.id], unread: false }])));
            return done;
          }, "All read.")}><CheckCheck /> Mark all read</Button>
        )}
      </div>
      {shown.length ? (
        <ul className="divide-y divide-line overflow-hidden rounded-card border border-line bg-surface-1">
          {shown.map((i) => <NewsItem key={i.id} item={i} onChange={(id, c) => setChanged((old) => ({ ...old, [id]: { ...old[id], ...c } }))} />)}
        </ul>
      ) : <Empty icon={Search} action={<Button variant="secondary" onClick={() => change(NONE)}>Clear the filters</Button>}>Nothing matches these filters.</Empty>}
      <ListCount shown={shown.length} total={items.length} one="notification" note={items.length >= most ? `, the last ${most}` : ""} />
    </div>
  );
}
