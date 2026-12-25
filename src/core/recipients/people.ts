import { and, asc, eq, exists, isNotNull, isNull, or, sql } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { rolePermissions, roles } from "@/core/permissions/schema";
import { siteAccess, sites } from "@/core/sites/schema";
import { memberPermissions } from "@/core/two-factor/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { workspaceModules } from "@/core/workspaces/schema";
import { permissionDefs } from "@/registry";

export interface Person { id: string; name: string; email: string }
export interface Member extends Person { isOwner: boolean; roleId: string }

/**
 * The same rule as `can(user, permission, { siteId })`, for all members at once.
 * Without a site it is about the whole workspace, so people limited to some sites are left out.
 */
export async function peopleWho(ex: Executor, workspaceId: string, permission: string, siteId: string | null): Promise<Member[]> {
  const def = permissionDefs.get(permission);
  if (!def) throw new Error(`Unknown permission: ${permission}`);
  if (def.module !== "core") {
    const [on] = await ex.select({ enabled: workspaceModules.enabled }).from(workspaceModules).where(and(eq(workspaceModules.workspaceId, workspaceId), eq(workspaceModules.module, def.module)));
    if (!on?.enabled) return [];
  }
  const holds = exists(ex.select({ one: sql`1` }).from(rolePermissions).where(and(eq(rolePermissions.roleId, roles.id), eq(rolePermissions.permission, permission))));
  const extra = def.perPerson && exists(ex.select({ one: sql`1` }).from(memberPermissions).where(and(eq(memberPermissions.workspaceId, workspaceId), eq(memberPermissions.userId, users.id), eq(memberPermissions.permission, permission))));
  const reaches = siteId && def.siteScoped
    ? exists(
        ex.select({ one: sql`1` }).from(sites).leftJoin(siteAccess, and(eq(siteAccess.siteId, sites.id), eq(siteAccess.userId, users.id)))
          .where(and(eq(sites.id, siteId), isNull(sites.archivedAt), or(isNotNull(siteAccess.id), eq(sites.clientId, workspaceMembers.clientId)))),
      )
    : sql`false`;
  const rows = await ex
    .select({ id: users.id, name: users.name, email: users.email, isOwner: roles.isOwner, roleId: roles.id })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
    .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, "active"), isNull(users.disabledAt), or(eq(roles.isOwner, true), and(extra ? or(holds, extra) : holds, or(eq(roles.siteScope, "all"), reaches)))))
    .orderBy(asc(workspaceMembers.createdAt), asc(users.email));
  return rows.map((r) => ({ ...r, name: r.name || r.email }));
}
