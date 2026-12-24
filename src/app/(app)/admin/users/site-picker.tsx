"use client";

import { Search } from "lucide-react";
import { useState } from "react";
import { Button, Input } from "@/ui/kit";
import { plain } from "@/ui/plain";

/** Checkboxes with a search. The hidden ones stay in the form, so searching never loses a choice. */
export function SitePicker({ sites, assigned }: { sites: { id: string; name: string; domain: string }[]; assigned: string[] }) {
  const [q, setQ] = useState("");
  const [picked, setPicked] = useState(() => new Set(assigned));
  const [onlyPicked, setOnlyPicked] = useState(false);
  const words = plain(q.trim());
  const shows = (s: (typeof sites)[number]) => (!words || plain(`${s.name} ${s.domain}`).includes(words)) && (!onlyPicked || picked.has(s.id));
  const none = !sites.some(shows);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative min-w-40 flex-1">
          <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-2.5 text-hint" />
          <Input type="search" aria-label="Search sites" placeholder="Site or domain" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} className="ps-9" />
        </div>
        <Button variant="ghost" aria-pressed={onlyPicked} onClick={() => setOnlyPicked(!onlyPicked)}>{onlyPicked ? "Show all" : <>Chosen: <span className="num">{picked.size}</span></>}</Button>
      </div>
      <div className="max-h-80 overflow-y-auto rounded-control border border-line p-1">
        {sites.map((s) => (
          <label key={s.id} hidden={!shows(s)} className="flex items-center gap-3 rounded-control px-2 py-1.5 hover:bg-surface-3 [&[hidden]]:hidden">
            <input
              type="checkbox" name="site" value={s.id} checked={picked.has(s.id)}
              onChange={(e) => {
                const next = new Set(picked);
                if (e.target.checked) next.add(s.id);
                else next.delete(s.id);
                setPicked(next);
              }}
            />
            <span className="min-w-0">{s.name} <span className="type-hint block wrap-anywhere text-muted">{s.domain}</span></span>
          </label>
        ))}
        {none && <p className="px-2 py-4 text-center text-muted">{onlyPicked && !words ? "No site is chosen." : "No site matches."}</p>}
      </div>
    </div>
  );
}
