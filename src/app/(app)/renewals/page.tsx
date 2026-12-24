import { CalendarClock, Plus } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can, canEverywhere } from "@/core/permissions/can";
import { listPeople, listRenewals } from "@/modules/monitoring/renewals";
import { RenewalsList } from "@/modules/monitoring/ui/renewals-list";
import { Empty, LinkButton, PageHeader } from "@/ui/kit";

export const metadata: Metadata = { title: "Renewals" };

export default async function RenewalsPage() {
  const user = await requirePage("monitoring.read");
  const [rows, clients, people] = await Promise.all([
    listRenewals(user),
    can(user, "core.clients.read") ? listClients(user) : [],
    canEverywhere(user, "core.sites.internal") ? listPeople(user) : [],
  ]);
  const canAdd = can(user, "monitoring.renewals.manage");
  return (
    <>
      <PageHeader title="Renewals" sub="Domains, SSL certificates and everything else with an expiry date.">
        {canAdd && <LinkButton href="/renewals/new"><Plus /> Add renewal</LinkButton>}
      </PageHeader>
      {rows.length ? (
        <RenewalsList
          rows={rows}
          clients={clients.map((c) => ({ value: c.id, label: c.name }))}
          people={people.map((p) => ({ value: p.id, label: p.name || p.email }))}
          timezone={user.workspace.timezone}
          opensSites={can(user, "core.sites.read")}
        />
      ) : (
        <Empty icon={CalendarClock} action={canAdd && <LinkButton href="/renewals/new" variant="secondary"><Plus /> Add renewal</LinkButton>}>
          Nothing to renew yet. Domains and certificates appear here once a site is added.
        </Empty>
      )}
    </>
  );
}
