import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can, canEverywhere } from "@/core/permissions/can";
import { assignableUsers, listSites, type SiteFilters } from "@/core/sites/service";
import { isUuid } from "@/core/validation";
import { Badge, Button, Empty, Input, LinkButton, PageHeader, Select, Table, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Sites" };

const STATUSES = ["active", "paused", "archived"] as const;

export default async function SitesPage({ searchParams }: PageProps<"/sites">) {
  const user = await requirePage("core.sites.read");
  const params = await searchParams;
  const get = (k: string) => (typeof params[k] === "string" ? params[k].trim() : "");
  const id = (k: string) => (isUuid(get(k)) ? get(k) : undefined);
  const filters: SiteFilters = {
    q: get("q").slice(0, 100),
    clientId: id("client"),
    userId: id("user"),
    status: STATUSES.find((s) => s === get("status")),
  };
  const canAdd = canEverywhere(user, "core.sites.write");
  const [sites, clients, people] = await Promise.all([
    listSites(user, filters),
    can(user, "core.clients.read") ? listClients(user) : [],
    canAdd ? assignableUsers(user) : [],
  ]);
  const filtered = Object.values(filters).some(Boolean);
  return (
    <>
      <PageHeader title="Sites" sub={`${sites.length} ${filtered ? "matching" : "in total"}`}>
        {canAdd && <LinkButton href="/sites/import" variant="secondary">Import</LinkButton>}
        {canAdd && <LinkButton href="/sites/new">Add site</LinkButton>}
      </PageHeader>
      <form className="mb-4 flex flex-wrap gap-2">
        <Input name="q" type="search" defaultValue={filters.q} placeholder="Name or domain" aria-label="Search" className="max-w-56" />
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
        <Select name="status" defaultValue={filters.status ?? ""} aria-label="Status" className="w-auto">
          <option value="">Active and paused</option>
          <option value="active">Active</option>
          <option value="paused">Paused</option>
          <option value="archived">Archived</option>
        </Select>
        <Button type="submit" variant="secondary">Filter</Button>
        {filtered && <LinkButton href="/sites" variant="ghost">Clear</LinkButton>}
      </form>
      {sites.length ? (
        <Table head={["Site", "Client", "Platform", "Status"]}>
          {sites.map((s) => (
            <tr key={s.id}>
              <td>
                <Link href={`/sites/${s.id}`} className={textLink}>{s.name}</Link>
                <div className="text-xs text-muted">{s.domain}</div>
              </td>
              <td>{s.client ?? "–"}</td>
              <td>{s.platform === "wordpress" ? (s.hasWoocommerce ? "WordPress + WooCommerce" : "WordPress") : s.platform === "other" ? "Other" : "Unknown"}</td>
              <td><Badge tone={s.archivedAt ? "neutral" : s.status === "active" ? "ok" : "warn"}>{s.archivedAt ? "archived" : s.status}</Badge></td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty>{filtered ? "No site matches these filters." : canAdd ? "No sites yet. Add the first one by its domain." : "No site is assigned to you yet."}</Empty>
      )}
    </>
  );
}
