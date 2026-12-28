import { Archive, Globe, Plus } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { can, canEverywhere } from "@/core/permissions/can";
import { listSites } from "@/core/sites/service";
import { localDay } from "@/core/validation";
import { getSitesList } from "@/modules/monitoring/sites-list";
import { SitesTable } from "@/modules/monitoring/ui/sites-table";
import { TICKET_TYPES, TYPE_LABELS } from "@/modules/tickets/constants";
import { LiveTickets } from "@/modules/tickets/ui/live-tickets";
import { OpenBadges } from "@/modules/tickets/ui/open-badges";
import { noAccessBySite } from "@/modules/vault/service";
import { lastWorkBySite } from "@/modules/worklog/service";
import { ago, capital } from "@/modules/worklog/words";
import { formatDate } from "@/ui/format";
import { Empty, LinkButton, Numbers, PageHeader } from "@/ui/kit";
import { LiveRefresh } from "@/ui/live-refresh";
import { loadOpenTickets } from "../open-tickets";
import { PlainSites } from "./plain-sites";
import { SitesMenu } from "./sites-menu";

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
  const [data, basic, work, noAccess, open] = await Promise.all([
    monitored ? getSitesList(user) : null,
    monitored ? [] : listSites(user),
    can(user, "worklog.read") ? lastWorkBySite(user) : null,
    can(user, "vault.read") ? noAccessBySite(user) : {},
    loadOpenTickets(),
  ]);
  const cells = open && Object.fromEntries(Object.entries(open).map(([id, o]) => [id, { total: o.total, urgent: o.urgent, types: o.types.map((t) => t.type as string), badges: <OpenBadges siteId={id} open={o} short={o.types.length > 2} /> }]));
  const today = localDay(new Date(), user.workspace.timezone);
  const worked = work && Object.fromEntries(Object.entries(work).map(([id, day]) => [id, { text: capital(ago(day, today)), exact: formatDate(day, "UTC", false) }]));
  const list = data?.sites ?? basic;
  const clients = new Set(list.flatMap((s) => s.client ?? [])).size;
  const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return (
    <>
      <LiveTickets />
      <PageHeader
        title="Sites"
        sub={<div className="flex flex-wrap items-center gap-x-3 gap-y-1"><span><Numbers>{count(list.length, "site") + (clients ? ` · ${count(clients, "client")}` : "")}</Numbers></span>{data && <LiveRefresh at={data.at.toISOString()} />}</div>}
      >
        <SitesMenu canImport={canAdd} />
        {canAdd && <LinkButton href="/sites/new"><Plus /> Add site</LinkButton>}
      </PageHeader>
      {data?.sites.length ? (
        <SitesTable sites={data.sites} dates={data.dates} worked={worked} noAccess={noAccess} tickets={cells} ticketTypes={TICKET_TYPES.map((value) => ({ value, label: TYPE_LABELS[value] }))} />
      ) : basic.length ? <PlainSites sites={basic} archived={false} tickets={cells} /> : (
        <Empty icon={Globe} action={canAdd && <LinkButton href="/sites/new" variant="secondary"><Plus /> Add site</LinkButton>}>
          {canAdd ? "No sites yet. Add the first one by its domain." : "No site is assigned to you yet."}
        </Empty>
      )}
    </>
  );
}
