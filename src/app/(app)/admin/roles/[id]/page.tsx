import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { deleteRoleAction } from "@/core/permissions/actions";
import { getRoleForEdit } from "@/core/permissions/service";
import { isUuid } from "@/core/validation";
import { permissionDefs } from "@/registry";
import { Crumb } from "@/ui/crumbs";
import { ActionButton } from "@/ui/form";
import { Badge, Notice, PageHeader } from "@/ui/kit";
import { permissionGroups } from "../groups";
import { RoleForm } from "../role-form";

export const metadata: Metadata = { title: "Role" };

export default async function RolePage({ params }: PageProps<"/admin/roles/[id]">) {
  const user = await requirePage("core.roles.manage");
  const { id } = await params;
  if (!isUuid(id)) notFound();
  const role = await getRoleForEdit(user, id).catch((err) => {
    if (err instanceof UserError) notFound();
    throw err;
  });
  const above = !user.isOwner && role.permissions.some((p) => !user.permissions.has(p));
  return (
    <>
      <Crumb href={`/admin/roles/${id}`} name={role.name} />
      <PageHeader title={role.name} sub={role.systemKey ? <Badge>Built in</Badge> : undefined}>
        {!role.systemKey && !above && (
          <ActionButton variant="danger" action={deleteRoleAction.bind(null, id)} confirm={`Delete the role ${role.name}? This can't be undone.`}>Delete</ActionButton>
        )}
      </PageHeader>
      <div className="space-y-4">
        {role.isOwner && <Notice tone="warn">The Owner role always has every permission, so nobody can lock themselves out. It can&apos;t be edited.</Notice>}
        {above && <Notice tone="warn">This role has permissions you don&apos;t have, so you can&apos;t edit it.</Notice>}
        <RoleForm
          role={{ id: role.id, name: role.name, siteScope: role.siteScope, permissions: role.isOwner ? [...permissionDefs.keys()] : role.permissions }}
          readOnly={role.isOwner || above}
          groups={permissionGroups(user)}
        />
      </div>
    </>
  );
}
