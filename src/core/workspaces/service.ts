import { and, eq } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import type { SystemRoleKey } from "@/core/modules/types";
import { syncRules } from "@/core/notifications/rules/defaults";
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
export async function syncModules(ex: Executor, workspaceId: string, newRoleIds: string[] = []) {
  const systemRoles = await ex.select().from(roles).where(eq(roles.workspaceId, workspaceId));
  for (const mod of modules) {
    const added = await ex
      .insert(workspaceModules)
      .values({ workspaceId, module: mod.key })
      .onConflictDoNothing()
      .returning();
    const grants = Object.entries(mod.defaultGrants).flatMap(([key, permissions]) => {
      const role = systemRoles.find((r) => r.systemKey === key);
      return role && (added.length || newRoleIds.includes(role.id)) ? permissions.map((permission) => ({ workspaceId, roleId: role.id, permission })) : [];
    });
    if (grants.length) await ex.insert(rolePermissions).values(grants).onConflictDoNothing();
  }
  await syncRules(ex, workspaceId);
}

export async function createWorkspace(ex: Executor, input: { name: string; slug: string }) {
  const [workspace] = await ex.insert(workspaces).values(input).returning();
  await ensureSystemRoles(ex, workspace!.id);
  return workspace!;
}

/** Adds the system roles, modules and default permissions that are missing. What is there stays as it is. */
export async function ensureSystemRoles(ex: Executor, workspaceId: string) {
  const existing = await ex.select({ key: roles.systemKey }).from(roles).where(eq(roles.workspaceId, workspaceId));
  const missing = SYSTEM_ROLES.filter((r) => !existing.some((e) => e.key === r.key));
  const added = missing.length
    ? await ex
        .insert(roles)
        .values(missing.map((r) => ({ workspaceId, name: r.name, systemKey: r.key, isOwner: r.key === "owner", siteScope: r.siteScope })))
        .returning({ id: roles.id })
    : [];
  await syncModules(ex, workspaceId, added.map((r) => r.id));
}

export async function getSystemRole(ex: Executor, workspaceId: string, key: SystemRoleKey) {
  const [role] = await ex
    .select()
    .from(roles)
    .where(and(eq(roles.workspaceId, workspaceId), eq(roles.systemKey, key)));
  if (!role) throw new Error(`Missing system role: ${key}`);
  return role;
}
