"use client";

import { cn } from "./cn";

/** Two or three ways to do the same thing, one at a time. */
export const Segmented = <T extends string>({ label, value, onChange, options }: { label: string; value: T; onChange: (v: T) => void; options: { value: T; label: string }[] }) => (
  <div role="group" aria-label={label} className="flex gap-1 rounded-control border border-line-strong bg-surface-2 p-1">
    {options.map((o) => (
      <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)} className={cn("type-label h-7 flex-1 rounded-control px-3", o.value === value ? "bg-surface-3 text-fg" : "text-muted hover:text-fg")}>{o.label}</button>
    ))}
  </div>
);
