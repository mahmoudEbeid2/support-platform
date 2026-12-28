import { and, asc, count, eq } from "drizzle-orm";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { db, type Executor } from "@/core/db/client";
import { isUniqueViolation } from "@/core/db/errors";
import { ForbiddenError, UserError } from "@/core/errors";
import { invitations, workspaceMembers } from "@/core/users/schema";
import { permissionDefs } from "@/registry";
import { authorize, can, type CurrentUser } from "./can";
import { rolePermissions, roles } from "./schema";

export type Role = typeof roles.$inferSelect & { permissions: string[] };

export async function getRole(ex: Executor, workspaceId: string, roleId: string): Promise<Role> {
  const [role] = await ex.select().from(roles).where(and(eq(roles.id, roleId), eq(roles.workspaceId, workspaceId)));
  if (!role) throw new UserError("Role not found.");
  const perms = await ex.select().from(rolePermissions).where(eq(rolePermissions.roleId, roleId));
  return { ...role, permissions: perms.map((p) => p.permission).filter((p) => !permissionDefs.get(p)?.ownerOnly) };
}

/** Nobody can hand out more than they have themselves. */
export function assertCanGrant(user: CurrentUser, role: { isOwner: boolean; permissions: string[] }) {
  if (user.isOwner) return;
  if (role.isOwner) throw new ForbiddenError("Only an Owner can give or change the Owner role.");
  const missing = role.permissions.filter((p) => !user.permissions.has(p));
  if (missing.length) {
    const labels = missing.map((p) => permissionDefs.get(p)?.label ?? p).join(", ");
    throw new ForbiddenError(`This role has permissions you don't have: ${labels}.`);
  }
}

/** Needed by both the roles page and the role picker on the users page. */
export async function listRoles(user: CurrentUser) {
  if (!can(user, "core.roles.manage")) authorize(user, "core.users.manage");
  const rows = await db
    .select({ role: roles, members: count(workspaceMembers.id) })
    .from(roles)
    .leftJoin(workspaceMembers, eq(workspaceMembers.roleId, roles.id))
    .where(eq(roles.workspaceId, user.workspace.id))
    .groupBy(roles.id)
    .orderBy(asc(roles.createdAt), asc(roles.name));
  return rows.map((r) => ({ ...r.role, members: r.members }));
}

export async function getRoleForEdit(user: CurrentUser, roleId: string) {
  authorize(user, "core.roles.manage");
  return getRole(db, user.workspace.id, roleId);
}

export const roleInput = z
  .object({
    name: z.string().trim().min(1, "Enter a name").max(60),
    siteScope: z.enum(["all", "assigned"]),
    permissions: z.array(z.string().refine((p) => permissionDefs.has(p), "Unknown permission").refine((p) => !permissionDefs.get(p)?.ownerOnly, "Only Owners can have this permission")),
  })
  .refine((r) => r.siteScope === "all" || r.permissions.every((p) => permissionDefs.get(p)?.siteScoped), {
    message: "Roles limited to assigned sites can't have workspace-wide permissions.",
  });

/** Creates a role, or updates it when `roleId` is given. */
export async function saveRole(user: CurrentUser, roleId: string | null, input: z.input<typeof roleInput>) {
  authorize(user, "core.roles.manage");
  const data = roleInput.parse(input);
  const permissions = [...new Set(data.permissions)].sort();
  assertCanGrant(user, { isOwner: false, permissions });
  const workspaceId = user.workspace.id;
  try {
    return await db.transaction(async (tx) => {
      const before = roleId ? await getRole(tx, workspaceId, roleId) : null;
      if (before) {
        if (before.isOwner) throw new UserError("The Owner role always has every permission and can't be edited.");
        assertCanGrant(user, before);
      }
      const values = { name: data.name, siteScope: data.siteScope };
      const [role] = before
        ? await tx.update(roles).set(values).where(eq(roles.id, before.id)).returning()
        : await tx.insert(roles).values({ ...values, workspaceId }).returning();
      if (before) await tx.delete(rolePermissions).where(eq(rolePermissions.roleId, before.id));
      if (permissions.length) {
        await tx.insert(rolePermissions).values(permissions.map((permission) => ({ workspaceId, roleId: role!.id, permission })));
      }
      await logUserAction(tx, user, {
        action: before ? "role.update" : "role.create",
        target: { type: "role", id: role!.id, name: role!.name },
        data: before
          ? {
              name: { from: before.name, to: data.name },
              siteScope: { from: before.siteScope, to: data.siteScope },
              added: permissions.filter((p) => !before.permissions.includes(p)),
              removed: before.permissions.filter((p) => !permissions.includes(p)),
            }
          : { siteScope: data.siteScope, permissions },
      });
      return role!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError(`There is already a role named "${data.name}".`);
    throw err;
  }
}

export async function deleteRole(user: CurrentUser, roleId: string) {
  authorize(user, "core.roles.manage");
  await db.transaction(async (tx) => {
    const role = await getRole(tx, user.workspace.id, roleId);
    if (role.systemKey) throw new UserError("System roles can't be deleted.");
    assertCanGrant(user, role);
    const [m] = await tx.select({ n: count() }).from(workspaceMembers).where(eq(workspaceMembers.roleId, roleId));
    const [i] = await tx.select({ n: count() }).from(invitations).where(eq(invitations.roleId, roleId));
    if (m!.n || i!.n) throw new UserError("This role is used by members or invitations, so it can't be deleted.");
    await tx.delete(roles).where(eq(roles.id, roleId));
    await logUserAction(tx, user, {
      action: "role.delete",
      target: { type: "role", id: roleId, name: role.name },
      data: { permissions: role.permissions },
    });
  });
}
