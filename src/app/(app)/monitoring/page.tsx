import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { listOpenEvents } from "@/core/events/inbox";
import { can, canEverywhere } from "@/core/permissions/can";
import { assignableUsers } from "@/core/sites/service";
import { isUuid } from "@/core/validation";
import { listProviderNames } from "@/modules/monitoring/providers/service";
import { listMonitoring, SITE_STATUSES } from "@/modules/monitoring/service";
import { DaysLeft } from "@/modules/monitoring/ui/days-left";
import { OpenEvents } from "@/modules/monitoring/ui/open-events";
import { STATUS_LABELS, StatusBadge } from "@/modules/monitoring/ui/status";
import { AutoRefresh } from "@/ui/auto-refresh";
import { formatDate, formatDuration } from "@/ui/format";
import { Button, Empty, LinkButton, PageHeader, Select, Table, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Monitoring" };

export default async function MonitoringPage({ searchParams }: PageProps<"/monitoring">) {
  const user = await requirePage("monitoring.read");
  const params = await searchParams;
  const get = (k: string) => (typeof params[k] === "string" ? params[k] : "");
  const id = (k: string) => (isUuid(get(k)) ? get(k) : undefined);
  // Who works on a site is internal, so only those who manage the teams can filter by it.
  const seesPeople = canEverywhere(user, "core.sites.write");
  const filters = {
    clientId: id("client"),
    userId: seesPeople ? id("user") : undefined,
    status: SITE_STATUSES.find((s) => s === get("status")),
    registrar: get("registrar") || undefined,
    hosting: get("hosting") || undefined,
  };
  const showRegistrar = get("columns") === "registrar";
  const [{ sites, counts }, events, clients, people, { registrars, hosts }] = await Promise.all([
    listMonitoring(user, filters),
    listOpenEvents(user, "monitoring"),
    can(user, "core.clients.read") ? listClients(user) : [],
    seesPeople ? assignableUsers(user) : [],
    listProviderNames(user),
  ]);
  const filtered = Object.values(filters).some(Boolean);
  const opensSites = can(user, "core.sites.read");
  return (
    <>
      <AutoRefresh seconds={30} />
      <PageHeader
        title="Monitoring"
        sub={SITE_STATUSES.filter((s) => counts[s]).map((s) => `${counts[s]} ${STATUS_LABELS[s].toLowerCase()}`).join(" · ") || undefined}
      />
      <OpenEvents events={events} />
      <form className="mb-4 flex flex-wrap gap-2">
        <Select name="status" defaultValue={filters.status ?? ""} aria-label="Status" className="w-auto">
          <option value="">Any status</option>
          {SITE_STATUSES.map((s) => <option key={s} value={s}>{STATUS_LABELS[s]}</option>)}
        </Select>
        {clients.length > 0 && (
          <Select name="client" defaultValue={filters.clientId ?? ""} aria-label="Client" className="w-auto">
            <option value="">All clients</option>
            {clients.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        )}
        {people.length > 0 && (
          <Select name="user" defaultValue={filters.userId ?? ""} aria-label="Assigned to" className="w-auto">
            <option value="">Anyone</option>
            {people.map((p) => <option key={p.id} value={p.id}>{p.name || p.email}</option>)}
          </Select>
        )}
        {registrars.length > 0 && (
          <Select name="registrar" defaultValue={filters.registrar ?? ""} aria-label="Registrar" className="w-auto">
            <option value="">Any registrar</option>
            {registrars.map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        )}
        {hosts.length > 0 && (
          <Select name="hosting" defaultValue={filters.hosting ?? ""} aria-label="Hosting" className="w-auto">
            <option value="">Any host</option>
            {hosts.map((n) => <option key={n} value={n}>{n}</option>)}
          </Select>
        )}
        <label className="flex h-9 items-center gap-2">
          <input type="checkbox" name="columns" value="registrar" defaultChecked={showRegistrar} />
          Registrar column
        </label>
        <Button type="submit" variant="secondary">Filter</Button>
        {filtered && <LinkButton href={showRegistrar ? "/monitoring?columns=registrar" : "/monitoring"} variant="ghost">Clear</LinkButton>}
      </form>
      {sites.length ? (
        <Table head={["Site", "Client", "Status", "Problem", "Response", "Domain", ...(showRegistrar ? ["Registrar"] : []), "SSL", "Pages", "Products", "Last check"]}>
          {sites.map((s) => (
            <tr key={s.id}>
              <td>
                {opensSites ? <Link href={`/sites/${s.id}/monitoring`} className={textLink}>{s.name}</Link> : s.name}
                <div className="text-xs text-muted">{s.domain}</div>
              </td>
              <td>{s.client ?? "–"}</td>
              <td><StatusBadge status={s.status} /></td>
              <td className="max-w-md break-words">
                {s.problems.map((p) => (
                  <div key={p.check}>
                    {p.check}: {p.cause} <span className="text-xs text-muted">since {formatDate(p.startedAt, user.workspace.timezone)}</span>
                  </div>
                ))}
                {!s.problems.length && (s.status === "blocked" ? s.lastError : "–")}
              </td>
              <td className="whitespace-nowrap">{formatDuration(s.lastMs)}</td>
              <td><DaysLeft days={s.domainDays} /></td>
              {showRegistrar && <td>{s.registrar ?? "–"}</td>}
              <td><DaysLeft days={s.sslDays} /></td>
              <td>{s.pages?.toLocaleString("en") ?? "–"}</td>
              <td>{s.products?.toLocaleString("en") ?? "–"}</td>
              <td className="whitespace-nowrap">{formatDate(s.lastCheckedAt, user.workspace.timezone)}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty>{filtered ? "No site matches these filters." : "There are no sites to monitor yet."}</Empty>
      )}
    </>
  );
}
