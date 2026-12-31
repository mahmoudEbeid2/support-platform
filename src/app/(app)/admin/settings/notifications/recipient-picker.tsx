"use client";

import { Check, Search, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { NewsCategory } from "@/core/notifications/categories";
import { previewAction } from "@/core/notifications/rules/actions";
import type { RuleOptions } from "@/core/notifications/rules/service";
import type { Target } from "@/core/recipients/targets";
import { RESPONSIBILITIES } from "@/core/sites/constants";
import { Button, Input } from "@/ui/kit";
import { plain } from "@/ui/plain";
import { targetLook } from "@/ui/target-chip";

const keyOf = (t: Target) => JSON.stringify(t);

function groupsOf(category: NewsCategory, o: RuleOptions): { label: string; targets: Target[] }[] {
  return [
    { label: "Teams", targets: o.teams.map(({ id }) => ({ type: "team", id })) },
    { label: "Roles", targets: o.roles.map(({ id }) => ({ type: "role", id })) },
    { label: "People", targets: o.people.map(({ id }) => ({ type: "user", id })) },
    {
      label: "Automatic",
      targets: [
        ...(category === "tickets" ? [{ type: "ticket_assignee" }, { type: "ticket_requester" }, { type: "ticket_turn" }, { type: "ticket_watchers" }] as Target[] : []),
        ...(category === "tickets" || category === "chat" ? [{ type: "mentioned_user" }] as Target[] : []),
        { type: "site_responsible" }, ...RESPONSIBILITIES.map((responsibility) => ({ type: "site_responsible" as const, responsibility })),
        { type: "alert_list" }, { type: "alert_group" }, { type: "alert_fallback" }, { type: "owners" }, { type: "everyone" },
      ],
    },
  ];
}

/** Who hears about it: search, choose, and see right away who that is. */
export function RecipientPicker({ name, category, options, initial, siteId = null }: { name: string; category: NewsCategory; options: RuleOptions; initial: Target[]; siteId?: string | null }) {
  const [chosen, setChosen] = useState(initial);
  const [q, setQ] = useState("");
  const [names, setNames] = useState(false);
  const [preview, setPreview] = useState<{ people: string[]; groups: number; depends: boolean } | null>(null);
  useEffect(() => {
    let old = false;
    const timer = setTimeout(async () => {
      const found = await previewAction({ category, targets: chosen, siteId });
      if (!old && !("error" in found)) setPreview(found);
    }, 250);
    return () => {
      old = true;
      clearTimeout(timer);
    };
  }, [category, chosen, siteId]);
  const has = (t: Target) => chosen.some((c) => keyOf(c) === keyOf(t));
  const toggle = (t: Target) => setChosen(has(t) ? chosen.filter((c) => keyOf(c) !== keyOf(t)) : [...chosen, t]);
  const words = plain(q.trim());
  const groups = groupsOf(category, options).map((g) => ({ ...g, items: g.targets.flatMap((t) => {
    const look = targetLook(t, options);
    return look && (!words || plain(`${look.label} ${look.hint} ${g.label}`).includes(words)) ? [{ target: t, ...look }] : [];
  }) })).filter((g) => g.items.length);
  const n = preview?.people.length ?? 0;
  return (
    <div className="space-y-2">
      <input type="hidden" name={name} value={JSON.stringify(chosen)} />
      {chosen.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {chosen.map((t) => {
            const look = targetLook(t, options);
            return look && (
              <button key={keyOf(t)} type="button" onClick={() => toggle(t)} aria-label={`Remove ${look.label}`} className="type-label inline-flex min-h-7 items-center gap-1.5 rounded-full border border-brand bg-surface-2 px-2.5 text-start hover:bg-surface-3">
                <look.icon size={14} aria-hidden className="shrink-0" /> {look.label} <X size={14} aria-hidden className="shrink-0 text-muted" />
              </button>
            );
          })}
        </div>
      )}
      <div className="relative">
        <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-2.5 text-hint" />
        <Input type="search" aria-label="Search teams, roles and people" placeholder="Team, role or person" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} className="ps-9" />
      </div>
      <div className="max-h-56 overflow-y-auto rounded-control border border-line p-1">
        {groups.map((g) => (
          <div key={g.label} role="group" aria-label={g.label}>
            <p className="type-hint px-2 pt-2 pb-1 font-medium text-hint uppercase">{g.label}</p>
            {g.items.map(({ target, label, hint, icon: Icon }) => (
              <button key={keyOf(target)} type="button" aria-pressed={has(target)} onClick={() => toggle(target)} className="flex w-full items-center gap-2.5 rounded-control px-2 py-1.5 text-start hover:bg-surface-3">
                <Icon size={16} aria-hidden className="shrink-0 text-muted" />
                <span className="min-w-0 flex-1 wrap-anywhere">{label} {hint !== label && <span className="type-hint text-muted">{hint}</span>}</span>
                {has(target) && <Check size={16} aria-hidden className="shrink-0 text-brand" />}
              </button>
            ))}
          </div>
        ))}
        {!groups.length && <p className="px-2 py-4 text-center text-muted">Nobody matches.</p>}
      </div>
      <div role="status" className="type-hint text-muted">
        {!chosen.length ? "Nobody is chosen, so nobody hears about it." : preview && (
          <>
            <span className="num text-fg">{n}</span> {n === 1 ? "person" : "people"} will get this{preview.groups > 0 && <>, and <span className="num text-fg">{preview.groups}</span> Telegram group{preview.groups === 1 ? "" : "s"}</>}
            {n > 0 && <> · <Button variant="ghost" className="type-hint h-auto px-1 py-0 text-brand" aria-expanded={names} onClick={() => setNames(!names)}>{names ? "hide" : "see who"}</Button></>}
            {preview.depends && <p>Plus more people, depending on the site{category === "tickets" && " and the ticket"}.</p>}
            {names && <p className="mt-1 wrap-anywhere text-fg-2">{preview.people.join(", ")}</p>}
          </>
        )}
      </div>
    </div>
  );
}
