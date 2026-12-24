import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { archiveClientAction } from "@/core/clients/actions";
import { listClients } from "@/core/clients/service";
import { can } from "@/core/permissions/can";
import { listSites } from "@/core/sites/service";
import { Crumb } from "@/ui/crumbs";
import { ActionButton } from "@/ui/form";
import { Card, Details, PageHeader, textLink } from "@/ui/kit";
import { ClientForm } from "../client-form";

export const metadata: Metadata = { title: "Client" };

export default async function ClientPage({ params }: PageProps<"/clients/[id]">) {
  const user = await requirePage("core.clients.read");
  const { id } = await params;
  const client = (await listClients(user)).find((c) => c.id === id);
  if (!client) notFound();
  const sites = can(user, "core.sites.read") ? await listSites(user, { clientId: id }) : [];
  const manage = can(user, "core.clients.manage");
  return (
    <>
      <Crumb href={`/clients/${id}`} name={client.name} />
      <PageHeader title={client.name}>
        {manage && (
          <ActionButton action={archiveClientAction.bind(null, id)} confirm={`Archive ${client.name}? It leaves the lists and can't be restored from the app yet. Its history stays.`}>
            Archive
          </ActionButton>
        )}
      </PageHeader>
      <div className="grid items-start gap-5 lg:grid-cols-2">
        {manage ? <ClientForm client={client} /> : <Card title="Details"><Details items={[["Contact", client.contactEmail]]} /></Card>}
        <Card title="Sites">
          {sites.length ? (
            <ul className="space-y-2">{sites.map((s) => <li key={s.id}><Link href={`/sites/${s.id}`} className={textLink}>{s.name}</Link> <span className="text-muted">{s.domain}</span></li>)}</ul>
          ) : <p className="text-muted">No sites. Choose this client when you add or edit a site.</p>}
        </Card>
      </div>
    </>
  );
}
