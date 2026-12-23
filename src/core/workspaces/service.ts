import { and, eq } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import type { SystemRoleKey } from "@/core/modules/types";
import { rolePermissions, roles } from "@/core/permissions/schema";
import { modules } from "@/registry";
import { workspaceModules, workspaces } from "./schema";

const SYSTEM_ROLES: { key: SystemRoleKey; name: string; siteScope: "all" | "assigned" }[] = [
  { key: "owner", name: "Owner", siteScope: "all" },
  { key: "admin", name: "Admin", siteScope: "all" },
  { key: "developer", name: "Developer", siteScope: "all" },
  { key: "designer", name: "Designer (UX/UI)", siteScope: "all" },
  { key: "client", name: "Client", siteScope: "assigned" },
];

/**
 * Registers modules this workspace hasn't seen yet and gives the system roles
 * their default permissions, once per module. Later edits are never overwritten.
 * Runs on workspace creation and after every migration.
 */
export async function syncModules(ex: Executor, workspaceId: string) {
  const systemRoles = await ex.select().from(roles).where(eq(roles.workspaceId, workspaceId));
  for (const mod of modules) {
    const added = await ex
      .insert(workspaceModules)
      .values({ workspaceId, module: mod.key })
      .onConflictDoNothing()
      .returning();
    if (added.length === 0) continue;
    const grants = Object.entries(mod.defaultGrants).flatMap(([key, permissions]) => {
      const role = systemRoles.find((r) => r.systemKey === key);
      return role ? permissions.map((permission) => ({ workspaceId, roleId: role.id, permission })) : [];
    });
    if (grants.length) await ex.insert(rolePermissions).values(grants).onConflictDoNothing();
  }
}

export async function createWorkspace(ex: Executor, input: { name: string; slug: string }) {
  const [workspace] = await ex.insert(workspaces).values(input).returning();
  await ex.insert(roles).values(
    SYSTEM_ROLES.map((r) => ({
      workspaceId: workspace!.id,
      name: r.name,
      systemKey: r.key,
      isOwner: r.key === "owner",
      siteScope: r.siteScope,
    })),
  );
  await syncModules(ex, workspace!.id);
  return workspace!;
}

export async function getSystemRole(ex: Executor, workspaceId: string, key: SystemRoleKey) {
  const [role] = await ex
    .select()
    .from(roles)
    .where(and(eq(roles.workspaceId, workspaceId), eq(roles.systemKey, key)));
  if (!role) throw new Error(`Missing system role: ${key}`);
  return role;
}
