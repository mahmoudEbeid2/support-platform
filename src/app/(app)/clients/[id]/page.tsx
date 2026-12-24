import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { archiveClientAction } from "@/core/clients/actions";
import { listClients } from "@/core/clients/service";
import { can } from "@/core/permissions/can";
import { listSites } from "@/core/sites/service";
import { listMonitoring } from "@/modules/monitoring/service";
import { SiteBadge } from "@/modules/monitoring/ui/status";
import { LifecycleBadge } from "@/ui/lifecycle";
import { Crumb } from "@/ui/crumbs";
import { ActionButton } from "@/ui/form";
import { Card, Details, PageHeader } from "@/ui/kit";
import { PlatformIcon } from "@/ui/platform";
import { ClientForm } from "../client-form";

export const metadata: Metadata = { title: "Client" };

export default async function ClientPage({ params }: PageProps<"/clients/[id]">) {
  const user = await requirePage("core.clients.read");
  const { id } = await params;
  const client = (await listClients(user)).find((c) => c.id === id);
  if (!client) notFound();
  const now = new Date();
  const [sites, checked] = await Promise.all([
    can(user, "core.sites.read") ? listSites(user, { clientId: id }) : [],
    can(user, "monitoring.read") ? listMonitoring(user, { clientId: id }, now).then((m) => m.sites) : [],
  ]);
  const manage = can(user, "core.clients.manage");
  // The same order as the Sites page: problems first.
  const place = new Map(checked.map((s, i) => [s.id, i]));
  const ordered = [...sites].sort((a, b) => (place.get(a.id) ?? 0) - (place.get(b.id) ?? 0));
  return (
    <>
      <Crumb href={`/clients/${id}`} name={client.name} />
      <PageHeader title={client.name} sub={client.contactEmail}>
        {manage && (
          <ActionButton variant="danger" action={archiveClientAction.bind(null, id)} confirm={`Archive ${client.name}? It leaves the lists and can't be restored from the app yet. Its history stays.`}>
            Archive
          </ActionButton>
        )}
      </PageHeader>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <Card title="Sites" hint={checked.length > 1 ? "Problems first" : undefined}>
          {ordered.length ? (
            <ul className="divide-y divide-line">
              {ordered.map((s) => {
                const c = checked[place.get(s.id) ?? -1];
                return (
                  <li key={s.id} className="relative flex flex-wrap items-center justify-between gap-x-4 gap-y-1 py-3 first:pt-0 last:pb-0">
                    <div className="min-w-0">
                      <Link href={`/sites/${s.id}`} className="type-label after:absolute after:inset-0">{s.name}</Link>
                      <p className="type-hint flex items-center gap-1.5 text-muted">{s.platform && <PlatformIcon platform={s.platform} hasWoocommerce={s.hasWoocommerce} />}{s.domain}</p>
                    </div>
                    {c ? <SiteBadge {...c} downFor={c.status === "down" && c.downSince ? now.getTime() - c.downSince.getTime() : null} /> : <LifecycleBadge site={s} />}
                  </li>
                );
              })}
            </ul>
          ) : <p className="text-muted">No sites. Choose this client when you add or edit a site.</p>}
        </Card>
        {manage ? <ClientForm client={client} /> : <Card title="Details"><Details items={[["Contact", client.contactEmail]]} /></Card>}
      </div>
    </>
  );
}
