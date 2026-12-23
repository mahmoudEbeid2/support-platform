import type { CurrentUser } from "@/core/permissions/can";
import { modules } from "@/registry";

export const permissionGroups = (user: CurrentUser) =>
  modules.map((m) => ({
    name: m.name,
    permissions: m.permissions.map((p) => ({ ...p, grantable: user.isOwner || user.permissions.has(p.key) })),
  }));
