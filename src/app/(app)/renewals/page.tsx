import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can, canEverywhere } from "@/core/permissions/can";
import { isUuid } from "@/core/validation";
import { listProviderNames } from "@/modules/monitoring/providers/service";
import { listPeople, listRenewals, ROW_KINDS } from "@/modules/monitoring/renewals";
import { DaysLeft } from "@/modules/monitoring/ui/days-left";
import { RENEWAL_LABELS, SOURCE_LABELS } from "@/modules/monitoring/ui/labels";
import { formatDate } from "@/ui/format";
import { Button, Empty, LinkButton, PageHeader, Select, Table, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Upcoming renewals" };

export default async function RenewalsPage({ searchParams }: PageProps<"/renewals">) {
  const user = await requirePage("monitoring.read");
  const params = await searchParams;
  const get = (k: string) => (typeof params[k] === "string" ? params[k] : "");
  const id = (k: string) => (isUuid(get(k)) ? get(k) : undefined);
  const seesPeople = canEverywhere(user, "core.sites.internal");
  const filters = { kind: ROW_KINDS.find((k) => k === get("kind")), clientId: id("client"), ownerId: seesPeople ? id("owner") : undefined, registrar: get("registrar") || undefined };
  const [rows, clients, people, { registrars }] = await Promise.all([
    listRenewals(user, filters),
    can(user, "core.clients.read") ? listClients(user) : [],
    seesPeople ? listPeople(user) : [],
    listProviderNames(user),
  ]);
  const filtered = Object.values(filters).some(Boolean);
  const opensSites = can(user, "core.sites.read");
  return (
    <>
      <PageHeader title="Upcoming renewals" sub="Domains, SSL certificates and everything else with an expiry date.">
        {can(user, "monitoring.renewals.manage") && <LinkButton href="/renewals/new">Add renewal</LinkButton>}
      </PageHeader>
      <form className="mb-4 flex flex-wrap gap-2">
        <Select name="kind" defaultValue={filters.kind ?? ""} aria-label="Type" className="w-auto">
          <option value="">All types</option>
          {ROW_KINDS.map((k) => <option key={k} value={k}>{RENEWAL_LABELS[k]}</option>)}
        </Select>
        {clients.length > 0 && (
          <Select name="client" defaultValue={filters.clientId ?? ""} aria-label="Client" className="w-auto">
            <option value="">All clients</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        )}
        {people.length > 0 && (
          <Select name="owner" defaultValue={filters.ownerId ?? ""} aria-label="Owner" className="w-auto">
            <option value="">Any owner</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name || p.email}</option>)}
          </Select>
        )}
        {registrars.length > 0 && (
          <Select name="registrar" defaultValue={filters.registrar ?? ""} aria-label="Registrar" className="w-auto">
            <option value="">Any registrar</option>
            {registrars.map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        )}
        <Button type="submit" variant="secondary">Filter</Button>
        {filtered && <LinkButton href="/renewals" variant="ghost">Clear</LinkButton>}
      </form>
      {rows.length ? (
        <Table head={["What", "Type", "Registrar", "Site", "Expires", "Left", "Source", "Owner", "Cost"]}>
          {rows.map((r) => (
            <tr key={r.key}>
              <td>{r.canManage ? <Link href={`/renewals/${r.renewalId}`} className={textLink}>{r.name}</Link> : r.name}</td>
              <td className="whitespace-nowrap">{RENEWAL_LABELS[r.kind]}</td>
              <td>{r.registrar?.url ? <a href={r.registrar.url} target="_blank" rel="noreferrer" className={textLink}>{r.registrar.name}</a> : (r.registrar?.name ?? "–")}</td>
              <td>
                {r.site ? (opensSites ? <Link href={`/sites/${r.site.id}/monitoring`} className={textLink}>{r.site.name}</Link> : r.site.name) : "–"}
                {r.client && <div className="text-xs text-muted">{r.client}</div>}
              </td>
              <td className="whitespace-nowrap">{r.expiresAt ? formatDate(r.expiresAt, user.workspace.timezone, false) : "Unknown"}</td>
              <td><DaysLeft days={r.daysLeft} /></td>
              <td>
                {r.source ? SOURCE_LABELS[r.source] : "–"}
                {r.error && <div className="max-w-56 text-xs break-words text-warn">{r.error}</div>}
              </td>
              <td>{r.owner ?? "–"}</td>
              <td className="whitespace-nowrap">{r.cost ?? "–"}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty>{filtered ? "Nothing matches these filters." : "Nothing to renew yet. Domains and certificates appear here once a site is added."}</Empty>
      )}
    </>
  );
}
