import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { listClients } from "@/core/clients/service";
import { can } from "@/core/permissions/can";
import { Empty, LinkButton, PageHeader, Table, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Clients" };

export default async function ClientsPage() {
  const user = await requirePage("core.clients.read");
  const clients = await listClients(user);
  const manage = can(user, "core.clients.manage");
  return (
    <>
      <PageHeader title="Clients">{manage && <LinkButton href="/clients/new">Add client</LinkButton>}</PageHeader>
      {clients.length ? (
        <Table head={["Client", "Contact", "Sites"]}>
          {clients.map((c) => (
            <tr key={c.id}>
              <td><Link href={`/clients/${c.id}`} className={textLink}>{c.name}</Link></td>
              <td>{c.contactEmail ?? "–"}</td>
              <td>{c.sites}</td>
            </tr>
          ))}
        </Table>
      ) : (
        <Empty>{manage ? "No clients yet. Add one, then link its sites to it." : "No clients to show."}</Empty>
      )}
    </>
  );
}
