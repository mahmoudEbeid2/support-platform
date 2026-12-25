"use client";

import { useState } from "react";
import { useAction } from "@/ui/form";
import { Button, Card } from "@/ui/kit";
import { linkSitesAction } from "../actions";
import type { Suggestion } from "../match";
import type { Pair } from "../service";
import { RoleBadges } from "./labels";

export const pairsOf = (list: Suggestion[]): Pair[] => list.flatMap((s) => s.roles.map((role) => ({ siteId: s.site.id, role })));

/** Checkboxes. `off` has the sites that are not chosen, so new ones start checked. */
export const SuggestionList = ({ list, off, onChange }: { list: Suggestion[]; off: Set<string>; onChange: (off: Set<string>) => void }) => (
  <ul className="max-h-72 overflow-y-auto rounded-control border border-line p-1">
    {list.map(({ site, roles }) => (
      <li key={site.id}>
        <label className="flex items-center gap-3 rounded-control px-2 py-1.5 hover:bg-surface-3">
          <input
            type="checkbox" checked={!off.has(site.id)}
            onChange={(e) => {
              const next = new Set(off);
              if (e.target.checked) next.delete(site.id);
              else next.add(site.id);
              onChange(next);
            }}
          />
          <span className="min-w-0 flex-1">{site.name} <span className="type-hint block wrap-anywhere text-muted">{site.domain}</span></span>
          <span className="flex flex-wrap justify-end gap-1"><RoleBadges roles={roles} /></span>
        </label>
      </li>
    ))}
  </ul>
);

export const sitesWaiting = (list: Suggestion[], provider: string) => (list.length === 1 ? `1 site uses ${provider} and isn't linked yet` : `${list.length} sites use ${provider} and aren't linked yet`);

export function SuggestedSites({ accountId, provider, list }: { accountId: string; provider: string; list: Suggestion[] }) {
  const [off, setOff] = useState(() => new Set(list.map((s) => s.site.id)));
  const [pending, run] = useAction();
  const chosen = list.filter((s) => !off.has(s.site.id));
  const link = (which: Suggestion[]) => run(() => linkSitesAction(accountId, pairsOf(which)));
  return (
    <Card title={sitesWaiting(list, provider)}>
      <SuggestionList list={list} off={off} onChange={setOff} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button variant="secondary" disabled={pending || !chosen.length} onClick={() => link(chosen)}>Link selected{chosen.length > 0 && <span className="num">{chosen.length}</span>}</Button>
        <Button variant="secondary" disabled={pending} onClick={() => link(list)}>Link all</Button>
      </div>
    </Card>
  );
}
