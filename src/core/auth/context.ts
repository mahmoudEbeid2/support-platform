import { and, asc, eq, isNull, or } from "drizzle-orm";
import { db } from "@/core/db/client";
import type { CurrentUser } from "@/core/permissions/can";
import { rolePermissions, roles } from "@/core/permissions/schema";
import { siteAccess, sites } from "@/core/sites/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { workspaceModules, workspaces } from "@/core/workspaces/schema";

/**
 * Loads the user behind a session. Null when the user or membership is
 * disabled, or when `sessionVersion` is outdated.
 */
export async function loadCurrentUser(userId: string, sessionVersion?: number): Promise<CurrentUser | null> {
  const [row] = await db
    .select({ user: users, member: workspaceMembers, role: roles, workspace: workspaces })
    .from(users)
    .innerJoin(workspaceMembers, and(eq(workspaceMembers.userId, users.id), eq(workspaceMembers.status, "active")))
    .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
    .innerJoin(workspaces, eq(workspaces.id, workspaceMembers.workspaceId))
    .where(and(eq(users.id, userId), isNull(users.disabledAt)))
    .orderBy(asc(workspaceMembers.createdAt))
    .limit(1);
  if (!row) return null;
  if (sessionVersion !== undefined && row.user.sessionVersion !== sessionVersion) return null;

  const { user, member, role, workspace } = row;
  const [perms, mods, siteRows] = await Promise.all([
    db.select({ p: rolePermissions.permission }).from(rolePermissions).where(eq(rolePermissions.roleId, role.id)),
    db
      .select({ m: workspaceModules.module })
      .from(workspaceModules)
      .where(and(eq(workspaceModules.workspaceId, workspace.id), eq(workspaceModules.enabled, true))),
    role.siteScope === "all"
      ? []
      : db
          .selectDistinct({ id: sites.id })
          .from(sites)
          .leftJoin(siteAccess, and(eq(siteAccess.siteId, sites.id), eq(siteAccess.userId, user.id)))
          .where(
            and(
              eq(sites.workspaceId, workspace.id),
              isNull(sites.archivedAt),
              or(
                eq(siteAccess.userId, user.id),
                member.clientId ? eq(sites.clientId, member.clientId) : undefined,
              ),
            ),
          ),
  ]);

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    workspace: { id: workspace.id, name: workspace.name, timezone: workspace.timezone },
    memberId: member.id,
    role: { id: role.id, name: role.name },
    isOwner: role.isOwner,
    siteScope: role.isOwner ? "all" : role.siteScope,
    permissions: new Set(perms.map((r) => r.p)),
    enabledModules: new Set(["core", ...mods.map((r) => r.m)]),
    siteIds: new Set(siteRows.map((r) => r.id)),
  };
}
