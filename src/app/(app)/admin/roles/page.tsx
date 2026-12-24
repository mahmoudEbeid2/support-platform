import { Check, Minus, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Fragment } from "react";
import { requirePage } from "@/core/auth/session";
import { getRoleForEdit, listRoles } from "@/core/permissions/service";
import { Badge, LinkButton, PageHeader, Table } from "@/ui/kit";
import { permissionGroups } from "./groups";

export const metadata: Metadata = { title: "Roles" };

export default async function RolesPage() {
  const user = await requirePage("core.roles.manage");
  const list = await listRoles(user);
  const roles = await Promise.all(list.map(async (r) => ({ ...r, permissions: new Set((await getRoleForEdit(user, r.id)).permissions) })));
  const groups = permissionGroups(user);
  const total = groups.reduce((n, g) => n + g.permissions.length, 0);
  return (
    <>
      <PageHeader title="Roles" sub="What people may see and do."><LinkButton href="/admin/roles/new"><Plus /> Add role</LinkButton></PageHeader>
      <div className="space-y-6">
        <Table head={["Role", "Sites", { label: "Permissions", className: "max-sm:hidden" }, "People"]}>
          {roles.map((r) => (
            <tr key={r.id} className="relative">
              <td><div className="flex flex-wrap items-center gap-2"><Link href={`/admin/roles/${r.id}`} className="type-label after:absolute after:inset-0">{r.name}</Link>{r.systemKey && <Badge>Built in</Badge>}</div></td>
              <td className="text-fg-2">{r.siteScope === "all" ? "All sites" : "Assigned sites only"}</td>
              <td className="max-sm:hidden"><span className="num">{r.isOwner ? total : r.permissions.size}</span><span className="text-muted"> of <span className="num">{total}</span></span></td>
              <td className="num">{r.members}</td>
            </tr>
          ))}
        </Table>
        <section>
          <h2 className="type-heading">Compare roles</h2>
          <p className="type-hint mb-3 text-hint">Open a role to change it</p>
          <Table head={["Permission", ...roles.map((r) => ({ label: r.name, className: "text-center" }))]}>
            {groups.map((g) => (
              <Fragment key={g.name}>
                <tr className="border-t border-line bg-surface-2"><th scope="colgroup" colSpan={roles.length + 1} className="type-label px-4 py-2 text-start">{g.name}</th></tr>
                {g.permissions.map((p) => (
                  <tr key={p.key}>
                    <td className="sticky start-0 min-w-44 bg-surface-1">{p.label}</td>
                    {roles.map((r) => (
                      <td key={r.id} className="text-center">
                        {r.isOwner || r.permissions.has(p.key) ? <Check size={16} role="img" aria-label="Yes" className="mx-auto text-fg" /> : <Minus size={16} role="img" aria-label="No" className="mx-auto text-hint" />}
                      </td>
                    ))}
                  </tr>
                ))}
              </Fragment>
            ))}
          </Table>
        </section>
      </div>
    </>
  );
}
