import { Archive, Globe, Plus } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can, canEverywhere } from "@/core/permissions/can";
import { assignableUsers, listSites } from "@/core/sites/service";
import { getSitesList } from "@/modules/monitoring/sites-list";
import { SitesTable } from "@/modules/monitoring/ui/sites-table";
import { Empty, LinkButton, PageHeader } from "@/ui/kit";
import { LiveRefresh } from "@/ui/live-refresh";
import { PlainSites } from "./plain-sites";

export const metadata: Metadata = { title: "Sites" };

export default async function SitesPage({ searchParams }: PageProps<"/sites">) {
  const user = await requirePage("core.sites.read");
  if ((await searchParams).status === "archived") {
    const sites = await listSites(user, { status: "archived" });
    return (
      <>
        <PageHeader title="Archived sites" sub="Their checks are off. Open one to restore it."><LinkButton href="/sites" variant="secondary">Back to sites</LinkButton></PageHeader>
        {sites.length ? <PlainSites sites={sites} archived /> : <Empty icon={Archive}>Nothing is archived.</Empty>}
      </>
    );
  }
  const canAdd = canEverywhere(user, "core.sites.write");
  const monitored = can(user, "monitoring.read");
  const [data, basic, clients, people] = await Promise.all([
    monitored ? getSitesList(user) : null,
    monitored ? [] : listSites(user),
    can(user, "core.clients.read") ? listClients(user) : [],
    canAdd ? assignableUsers(user) : [],
  ]);
  return (
    <>
      <PageHeader title="Sites" sub={data && <LiveRefresh at={data.at.toISOString()} />}>
        <LinkButton href="/sites?status=archived" variant="ghost"><Archive /> Archived</LinkButton>
        {canAdd && <LinkButton href="/sites/import" variant="secondary">Import</LinkButton>}
        {canAdd && <LinkButton href="/sites/new"><Plus /> Add site</LinkButton>}
      </PageHeader>
      {data?.sites.length ? (
        <SitesTable
          sites={data.sites}
          dates={data.dates}
          clients={clients.map((c) => ({ value: c.id, label: c.name }))}
          people={people.map((p) => ({ value: p.id, label: p.name || p.email }))}
        />
      ) : basic.length ? <PlainSites sites={basic} archived={false} /> : (
        <Empty icon={Globe} action={canAdd && <LinkButton href="/sites/new" variant="secondary"><Plus /> Add site</LinkButton>}>
          {canAdd ? "No sites yet. Add the first one by its domain." : "No site is assigned to you yet."}
        </Empty>
      )}
    </>
  );
}
