"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { FilterBar } from "@/ui/filters";
import { AREAS } from "./words";

type Values = { q: string; user: string; action: string };

/** The log is long, so the server filters it. The search waits until the typing stops. */
export function ActivityFilters({ values, people }: { values: Values; people: { value: string; label: string }[] }) {
  const router = useRouter();
  const [f, setF] = useState(values);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const change = (next: Partial<Values>) => {
    const all = { ...f, ...next };
    setF(all);
    clearTimeout(timer.current);
    const query = new URLSearchParams(Object.entries({ user: all.user, action: all.action, target: all.q.trim() }).filter(([, v]) => v)).toString();
    timer.current = setTimeout(() => start(() => router.replace(`/admin/activity${query ? `?${query}` : ""}`)), "q" in next ? 300 : 0);
  };
  // An old link can ask for one exact action.
  const areas = !f.action || AREAS.some((a) => a.value === f.action) ? AREAS : [...AREAS, { value: f.action, label: f.action }];
  return (
    <div className="flex flex-wrap items-center gap-3">
      <FilterBar
        values={f}
        change={change}
        search="Site, client, person…"
        onClear={f.q || f.user || f.action ? () => change({ q: "", user: "", action: "" }) : undefined}
        menus={[{ key: "action", label: "About", all: "Everything", options: areas }, { key: "user", label: "Person", all: "Everyone", options: people }]}
      />
      <span role="status" className="type-hint text-hint">{pending && "Loading…"}</span>
    </div>
  );
}
