"use client";

import { Search, ShieldCheck, TriangleAlert } from "lucide-react";
import Link from "next/link";
import { FilterChips, ListCount, useFilters } from "@/ui/filters";
import { Badge, Button, Empty, Input, Table } from "@/ui/kit";
import { plain } from "@/ui/plain";
import { ACCOUNT_KINDS, KIND_LABELS } from "../constants";
import type { AccountView } from "../service";
import { AccessBadge } from "./labels";

/** The sites of an account, each once: it can be there for the domain and for the hosting. */
export const sitesOf = (a: AccountView) => [...new Map(a.sites.map((s) => [s.siteId, s])).values()];

const SHOWS: { value: string; label: string; has: (a: AccountView) => boolean }[] = [
  { value: "", label: "All", has: () => true },
  ...ACCOUNT_KINDS.filter((k) => k !== "other").map((k) => ({ value: k as string, label: KIND_LABELS[k], has: (a: AccountView) => a.kind === k || a.sites.some((s) => s.role === (k === "email" ? "email_hosting" : k)) })),
  { value: "2fa", label: "Has 2FA", has: (a) => a.hasTotp },
  { value: "not_linked", label: "Not linked", has: (a) => !a.sites.length },
  { value: "no_access", label: "No access", has: (a) => a.accessStatus === "no_access" },
];
const KEYS = ["q", "show"] as const;

export function AccountsList({ accounts }: { accounts: AccountView[] }) {
  const { values: f, change } = useFilters(KEYS);
  const show = SHOWS.find((s) => s.value === f.show) ?? SHOWS[0]!;
  const words = plain(f.q.trim());
  const found = accounts.filter((a) => !words || plain([a.name, a.provider, a.username, ...a.sites.flatMap((s) => [s.name, s.domain])].join(" ")).includes(words));
  const shown = found.filter(show.has);
  return (
    <div className="space-y-4">
      <FilterChips label="Which accounts" value={show.value} onChange={(v) => change({ show: v })} options={SHOWS.map((s) => ({ value: s.value, label: s.label, count: found.filter(s.has).length }))} />
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-full sm:w-72">
          <Search size={16} aria-hidden className="pointer-events-none absolute start-3 top-2.5 text-hint" />
          <Input type="search" aria-label="Search" placeholder="Account, company, username or site" value={f.q} onChange={(e) => change({ q: e.target.value })} className="ps-9" />
        </div>
        <ListCount shown={shown.length} total={accounts.length} one="account" />
      </div>
      {shown.length ? (
        <Table head={["Account", { label: "Used for", className: "max-lg:hidden" }, { label: "Username", className: "max-md:hidden" }, "Sites", { label: "Access", className: "max-sm:hidden" }]}>
          {shown.map((a) => {
            const sites = sitesOf(a);
            const waiting = new Set(a.sites.filter((s) => !s.confirmed).map((s) => s.siteId)).size;
            return (
              <tr key={a.id} className="relative">
                <td className="min-w-40">
                  <Link href={`/accounts/${a.id}`} prefetch={false} className="type-label wrap-anywhere after:absolute after:inset-0">{a.name}</Link>
                  <div className="type-hint flex flex-wrap items-center gap-x-2 text-muted">{a.provider}{a.hasTotp && <span className="inline-flex items-center gap-1"><ShieldCheck size={12} aria-hidden /> 2FA</span>}{a.isCritical && <span className="inline-flex items-center gap-1 text-warn-text"><TriangleAlert size={12} aria-hidden /> Critical</span>}</div>
                  {a.accessStatus !== "have_access" && <div className="mt-1 sm:hidden"><AccessBadge status={a.accessStatus} /></div>}
                </td>
                <td className="max-lg:hidden"><Badge>{KIND_LABELS[a.kind]}</Badge></td>
                <td className="max-w-56 wrap-anywhere text-fg-2 max-md:hidden">{a.username || <span className="text-hint">–</span>}</td>
                <td>
                  {sites.length ? <><span className="num">{sites.length}</span> <span className="type-hint text-muted max-sm:hidden">{sites.slice(0, 2).map((s) => s.name).join(", ")}{sites.length > 2 && "…"}</span></> : <span className="text-hint">None</span>}
                  {waiting > 0 && <div className="type-hint text-warn-text"><span className="num">{waiting}</span> to confirm</div>}
                </td>
                <td className="max-w-56 max-sm:hidden"><AccessBadge status={a.accessStatus} note={a.accessNote} /></td>
              </tr>
            );
          })}
        </Table>
      ) : <Empty icon={Search} action={<Button variant="secondary" onClick={() => change({ q: "", show: "" })}>Clear the filters</Button>}>No account matches these filters.</Empty>}
    </div>
  );
}
