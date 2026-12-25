import { and, eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db, type Executor } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { teamMembers } from "@/core/teams/schema";
import { isUuid } from "@/core/validation";
import { linkAccess, links } from "./schema";

/** A link without a site is for the whole workspace, so people limited to some sites don't see it. */
export const mayDo = (user: CurrentUser, action: "read" | "manage", siteId: string | null) =>
  siteId ? can(user, `links.${action}`, { siteId }) : canEverywhere(user, `links.${action}`);

/** WHERE condition: the links this person may see. A private one only when they were given it. */
export function linkScope(user: CurrentUser): SQL {
  if (!can(user, "links.read")) return sql`false`;
  const tenant = eq(links.workspaceId, user.workspace.id);
  const teams = db.select({ id: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, user.id));
  const given = db.select({ id: linkAccess.linkId }).from(linkAccess).where(or(eq(linkAccess.userId, user.id), inArray(linkAccess.teamId, teams)));
  const open = user.isOwner ? undefined : or(eq(links.private, false), inArray(links.id, given));
  if (user.siteScope === "all") return and(tenant, open)!;
  return user.siteIds.size ? and(tenant, inArray(links.siteId, [...user.siteIds]), open)! : sql`false`;
}

/** Same answer for "doesn't exist" and "not yours". */
export async function findLink(ex: Executor, user: CurrentUser, id: string, o: { manage?: boolean } = {}) {
  const query = ex.select().from(links).where(and(eq(links.id, id), linkScope(user)));
  const [link] = isUuid(id) ? await (o.manage ? query.for("update") : query) : [];
  if (!link) throw new UserError("Link not found.");
  if (o.manage && !mayDo(user, "manage", link.siteId)) throw new ForbiddenError();
  return link;
}
