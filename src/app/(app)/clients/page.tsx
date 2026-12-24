import { Building2, Plus } from "lucide-react";
import type { Metadata } from "next";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can } from "@/core/permissions/can";
import { listSites } from "@/core/sites/service";
import { listMonitoring } from "@/modules/monitoring/service";
import { Empty, LinkButton, PageHeader } from "@/ui/kit";
import { ClientsTable } from "./clients-table";

export const metadata: Metadata = { title: "Clients" };

const PROBLEMS = ["down", "critical", "warning", "blocked"];

export default async function ClientsPage() {
  const user = await requirePage("core.clients.read");
  const monitored = can(user, "monitoring.read");
  const now = new Date();
  // The monitoring lists the worst sites first.
  const [clients, checked, plain] = await Promise.all([
    listClients(user),
    monitored ? listMonitoring(user, {}, now).then((m) => m.sites) : null,
    !monitored && can(user, "core.sites.read") ? listSites(user) : [],
  ]);
  const manage = can(user, "core.clients.manage");
  const rows = clients.map((c) => {
    const own = checked?.filter((s) => s.clientId === c.id) ?? [];
    const worst = own[0];
    const kinds = new Map((checked ? own : plain.filter((s) => s.client === c.name)).map((s) => [`${s.platform}${s.hasWoocommerce}`, { platform: s.platform, hasWoocommerce: s.hasWoocommerce }]));
    return {
      id: c.id, name: c.name, contactEmail: c.contactEmail, sites: c.sites, platforms: [...kinds.values()],
      worst: worst ? { status: worst.status, label: worst.label, onlySlow: worst.onlySlow, downFor: worst.status === "down" && worst.downSince ? now.getTime() - worst.downSince.getTime() : null } : null,
      problems: own.filter((s) => PROBLEMS.includes(s.status)).length,
    };
  });
  return (
    <>
      <PageHeader title="Clients" sub="Who the sites belong to.">{manage && <LinkButton href="/clients/new"><Plus /> Add client</LinkButton>}</PageHeader>
      {rows.length ? <ClientsTable clients={rows} monitored={monitored} /> : (
        <Empty icon={Building2} action={manage && <LinkButton href="/clients/new" variant="secondary"><Plus /> Add client</LinkButton>}>
          {manage ? "No clients yet. Add one, then link its sites to it." : "No clients to show."}
        </Empty>
      )}
    </>
  );
}
