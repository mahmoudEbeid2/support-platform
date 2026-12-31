"use client";

import { Trash2 } from "lucide-react";
import { RESPONSIBILITIES, RESPONSIBILITY_LABELS, type Responsibility } from "@/core/sites/constants";
import { cn } from "@/ui/cn";
import { Avatar, Button, Select } from "@/ui/kit";

export interface SitePerson { userId: string; responsibilities: Responsibility[] }

/** Who works on a site, and what each of them looks after. */
export function PeopleEditor({ access, onChange, people }: { access: SitePerson[]; onChange: (access: SitePerson[]) => void; people: { id: string; name: string; email: string }[] }) {
  const free = people.filter((p) => !access.some((a) => a.userId === p.id));
  const open = RESPONSIBILITIES.filter((r) => !access.some((a) => a.responsibilities.includes(r)));
  const toggle = (userId: string, r: Responsibility) =>
    onChange(access.map((a) => (a.userId !== userId ? a : { ...a, responsibilities: a.responsibilities.includes(r) ? a.responsibilities.filter((x) => x !== r) : [...a.responsibilities, r] })));
  return (
    <div className="space-y-4">
      {access.length > 0 && (
        <ul className="divide-y divide-line">
          {access.map((a) => {
            const person = people.find((p) => p.id === a.userId);
            const name = person?.name || person?.email || "?";
            return (
              <li key={a.userId} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-3 first:pt-0">
                <span className="flex min-w-0 flex-1 basis-48 items-center gap-3"><Avatar name={name} /><span className="min-w-0 truncate">{name}</span></span>
                <Button variant="ghost" size="icon" aria-label={`Remove ${name}`} title="Remove from this site" className="sm:order-last" onClick={() => onChange(access.filter((x) => x.userId !== a.userId))}><Trash2 /></Button>
                <span role="group" aria-label={`${name} is responsible for`} className="flex flex-wrap gap-1.5 max-sm:w-full">
                  {RESPONSIBILITIES.map((r) => {
                    const on = a.responsibilities.includes(r);
                    return (
                      <button
                        key={r} type="button" aria-pressed={on} title={RESPONSIBILITY_LABELS[r].hint} onClick={() => toggle(a.userId, r)}
                        className={cn("type-hint h-7 rounded-full border px-2.5 font-medium whitespace-nowrap", on ? "border-brand bg-brand text-on-brand" : "border-line-strong bg-surface-2 text-muted hover:text-fg")}
                      >{RESPONSIBILITY_LABELS[r].label}</button>
                    );
                  })}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {free.length > 0 && (
        <Select aria-label="Add a person" value="" onChange={(e) => onChange([...access, { userId: e.target.value, responsibilities: [] }])} className="max-w-72">
          <option value="">Add a person…</option>
          {free.map((p) => <option key={p.id} value={p.id}>{p.name ? `${p.name} (${p.email})` : p.email}</option>)}
        </Select>
      )}
      {open.length > 0 && <p className="type-hint text-muted">Nobody yet for: {open.map((r) => RESPONSIBILITY_LABELS[r].label.toLowerCase()).join(", ")}. Until then the roles in the notification rules hear about it, and tickets go to an Owner.</p>}
    </div>
  );
}
