"use client";

import { Search } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useState, type ReactNode } from "react";
import { cn } from "./cn";
import { Button, Input } from "./kit";
import { SelectMenu } from "./menu";

/**
 * Filters for a list that is on the page already, so they answer at once.
 * They are kept in the address, and a link to the page without them clears them.
 */
export function useFilters<K extends string>(keys: readonly K[]) {
  type Values = Record<K, string>;
  const params = useSearchParams();
  const read = () => Object.fromEntries(keys.map((k) => [k, params.get(k) ?? ""])) as Values;
  const [values, setValues] = useState(read);
  const [address, setAddress] = useState(params.toString());
  if (address !== params.toString()) {
    setAddress(params.toString());
    if (!params.size) setValues(read());
  }
  const change = (next: Partial<Values>) => {
    const all = { ...values, ...next };
    setValues(all);
    const query = new URLSearchParams(Object.entries<string>(all).filter(([, v]) => v)).toString();
    window.history.replaceState(null, "", query ? `?${query}` : window.location.pathname);
  };
  return { values, change };
}

export interface FilterMenu<K extends string> {
  key: K;
  /** For screen readers. */
  label: string;
  /** The choice that doesn't filter: "All clients". */
  all: string;
  options: { value: string; label: string }[];
}

/** The look of a chip, also for the ones that are links. */
export const chipStyle = (active: boolean) =>
  cn("type-label inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 whitespace-nowrap", active ? "border-brand bg-surface-2 text-fg" : "border-line-strong text-muted hover:bg-surface-3 hover:text-fg");

/** One choice out of a few, with how many there are of each. */
export const FilterChips = <V extends string>({ label, value, onChange, options, children }: {
  /** For screen readers. */
  label: string;
  value: V;
  onChange: (value: V) => void;
  options: { value: V; label: string; count?: number }[];
  children?: ReactNode;
}) => (
  <div role="group" aria-label={label} className="flex flex-wrap items-center gap-2">
    {options.map((o) => (
      <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)} className={chipStyle(o.value === value)}>
        {o.label}{o.count !== undefined && <span className="num text-hint">{o.count}</span>}
      </button>
    ))}
    {children}
  </div>
);

/** "12 of 96 sites": how many the filters left. */
export const ListCount = ({ shown, total, one, note = "" }: { shown: number; total: number; one: string; note?: string }) => (
  <p role="status" className="type-hint text-hint">
    <span className="num">{shown}</span>{shown !== total && <> of <span className="num">{total}</span></>} {total === 1 ? one : `${one}s`}{note}
  </p>
);

/** The search has the key `q`. Menus without choices don't show. */
export function FilterBar<K extends string>({ values, change, search, menus, onClear, children }: {
  values: Record<K | "q", string>;
  change: (next: Partial<Record<K | "q", string>>) => void;
  /** What the search looks at: "Site, domain or client". */
  search: string;
  menus: readonly FilterMenu<K>[];
  /** Set while something is filtered. */
  onClear?: () => void;
  children?: ReactNode;
}) {
  const set = (key: K | "q", value: string) => change({ [key]: value } as Partial<Record<K | "q", string>>);
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="relative w-full sm:w-56">
        <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-2.5 text-hint" />
        <Input type="search" aria-label="Search" placeholder={search} value={values.q} onChange={(e) => set("q", e.target.value)} className="ps-9" />
      </div>
      {menus.map((m) => m.options.length > 0 && (
        <SelectMenu key={m.key} label={m.label} value={values[m.key]} onValueChange={(v) => set(m.key, v)} options={[{ value: "", label: m.all }, ...m.options]} className={values[m.key] ? "border-brand" : undefined} />
      ))}
      {children}
      {onClear && <Button variant="ghost" onClick={onClear}>Clear</Button>}
    </div>
  );
}
