import type { Metadata } from "next";
import Link from "next/link";
import { requirePage } from "@/core/auth/session";
import { listRoles } from "@/core/permissions/service";
import { Badge, LinkButton, PageHeader, Table, textLink } from "@/ui/kit";

export const metadata: Metadata = { title: "Roles" };

export default async function RolesPage() {
  const roles = await listRoles(await requirePage("core.roles.manage"));
  return (
    <>
      <PageHeader title="Roles"><LinkButton href="/admin/roles/new">Add role</LinkButton></PageHeader>
      <Table head={["Role", "Sites", "Members"]}>
        {roles.map((r) => (
          <tr key={r.id}>
            <td><Link href={`/admin/roles/${r.id}`} className={textLink}>{r.name}</Link> {r.systemKey && <Badge>system</Badge>}</td>
            <td>{r.siteScope === "all" ? "All sites" : "Assigned sites only"}</td>
            <td>{r.members}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
