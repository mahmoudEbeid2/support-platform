"use client";

import { Search } from "lucide-react";
import { useState } from "react";
import { Button, Input } from "@/ui/kit";
import { plain } from "@/ui/plain";

export interface PickItem { id: string; name: string; hint: string }

/** Checkboxes with a search. The hidden ones stay in the form, so searching never loses a choice. */
export function PickList({ name, items, chosen, search, none, className = "max-h-80" }: {
  /** Of the form field. */
  name: string;
  items: PickItem[];
  chosen: string[];
  /** What the search looks at: "Site or domain". */
  search: string;
  none: { chosen: string; found: string };
  className?: string;
}) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState(() => new Set(chosen));
  const [onlyPicked, setOnlyPicked] = useState(false);
  const words = plain(q.trim());
  const shows = (i: PickItem) => (!words || plain(`${i.name} ${i.hint}`).includes(words)) && (!onlyPicked || picked.has(i.id));
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1">
          <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-2.5 text-hint" />
          <Input type="search" aria-label={`Search: ${search}`} placeholder={search} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} className="ps-9" />
        </div>
        <Button variant="ghost" aria-pressed={onlyPicked} onClick={() => setOnlyPicked(!onlyPicked)}>{onlyPicked ? "Show all" : <>Chosen: <span className="num">{picked.size}</span></>}</Button>
      </div>
      <div className={`${className} overflow-y-auto rounded-control border border-line p-1`}>
        {items.map((i) => (
          <label key={i.id} hidden={!shows(i)} className="flex items-center gap-3 rounded-control px-2 py-1.5 hover:bg-surface-3 [&[hidden]]:hidden">
            <input
              type="checkbox" name={name} value={i.id} checked={picked.has(i.id)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(i.id);
                else next.delete(i.id);
                setPicked(next);
              }}
            />
            <span className="min-w-0">{i.name} <span className="type-hint block wrap-anywhere text-muted">{i.hint}</span></span>
          </label>
        ))}
        {!items.some(shows) && <p className="px-2 py-4 text-center text-muted">{onlyPicked && !words ? none.chosen : none.found}</p>}
      </div>
    </div>
  );
}

export const SitePicker = ({ sites, chosen, className }: { sites: { id: string; name: string; domain: string }[]; chosen: string[]; className?: string }) => (
  <PickList name="site" items={sites.map((s) => ({ id: s.id, name: s.name, hint: s.domain }))} chosen={chosen} search="Site or domain" none={{ chosen: "No site is chosen.", found: "No site matches." }} className={className} />
);
