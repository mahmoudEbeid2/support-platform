import { ForbiddenError } from "@/core/errors";
import { permissionDefs } from "@/registry";

/** Everything `can()` needs, loaded fresh from the DB on every request. */
export interface CurrentUser {
  id: string;
  email: string;
  name: string;
  workspace: { id: string; name: string; timezone: string };
  memberId: string;
  role: { id: string; name: string };
  isOwner: boolean;
  siteScope: "all" | "assigned";
  permissions: ReadonlySet<string>;
  enabledModules: ReadonlySet<string>;
  /** Sites reachable with the `assigned` scope: via site_access or the user's client. */
  siteIds: ReadonlySet<string>;
  /** Signing in with a second step. Required: the workspace asks it from them, see Settings, Security. */
  twoFactor: { on: boolean; required: boolean };
  /** Request IP, for the activity log. */
  ip?: string;
}

export type Resource = { siteId: string };

/**
 * The one permission check. Without a resource it answers "anywhere?"; use
 * `canEverywhere` before an action that isn't tied to one site.
 */
export function can(user: CurrentUser, permission: string, resource?: Resource): boolean {
  const def = permissionDefs.get(permission);
  if (!def) throw new Error(`Unknown permission: ${permission}`);
  if (!user.enabledModules.has(def.module)) return false;
  if (!user.isOwner && (def.ownerOnly || !user.permissions.has(permission))) return false;
  if (user.siteScope === "all") return true;
  if (!def.siteScoped) return false;
  return resource ? user.siteIds.has(resource.siteId) : true;
}

export const canEverywhere = (user: CurrentUser, permission: string) =>
  user.siteScope === "all" && can(user, permission);

export function authorize(user: CurrentUser, permission: string, resource?: Resource) {
  if (!can(user, permission, resource)) throw new ForbiddenError();
}

export function authorizeEverywhere(user: CurrentUser, permission: string) {
  if (!canEverywhere(user, permission)) throw new ForbiddenError();
}
