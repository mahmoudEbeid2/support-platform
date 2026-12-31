import { and, count, eq, isNull } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { roles } from "@/core/permissions/schema";
import { users, workspaceMembers } from "@/core/users/schema";

/** The roles of a workspace, and how many active people have each. */
export async function rolesOf(ex: Executor, workspaceId: string) {
  return ex
    .select({ id: roles.id, name: roles.name, key: roles.systemKey, isOwner: roles.isOwner, people: count(users.id) })
    .from(roles)
    .leftJoin(workspaceMembers, and(eq(workspaceMembers.roleId, roles.id), eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, "active")))
    .leftJoin(users, and(eq(users.id, workspaceMembers.userId), isNull(users.disabledAt)))
    .where(eq(roles.workspaceId, workspaceId))
    .groupBy(roles.id);
}
export type RoleCount = Awaited<ReturnType<typeof rolesOf>>[number];

/** Who hears about it while nobody has a role: the Admins, or the Owners when there are none either. Null: someone has it. */
export function standInFor(all: readonly RoleCount[], roleId: string): RoleCount | null {
  if (all.find((r) => r.id === roleId)?.people !== 0) return null;
  return all.find((r) => r.key === "admin" && r.people > 0) ?? all.find((r) => r.isOwner) ?? null;
}
