import { and, eq, inArray, sql } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { tickets } from "./schema";

type Action = "read" | "create" | "reply" | "manage";

/** A ticket without a site belongs to the whole workspace, so people limited to some sites don't see it. */
export const mayDo = (user: CurrentUser, action: Action, siteId: string | null) =>
  siteId ? can(user, `tickets.${action}`, { siteId }) : canEverywhere(user, `tickets.${action}`);

/** WHERE condition: the tickets this person may read. Check `tickets.read` first. */
export function ticketScope(user: CurrentUser) {
  const tenant = eq(tickets.workspaceId, user.workspace.id);
  if (user.siteScope === "all") return tenant;
  return user.siteIds.size ? and(tenant, inArray(tickets.siteId, [...user.siteIds]))! : sql`false`;
}

/** Same answer for "doesn't exist" and "not yours". */
export async function findTicket(ex: Executor, user: CurrentUser, number: number, o: { may?: Action; lock?: boolean } = {}) {
  const query = ex.select().from(tickets).where(and(ticketScope(user), eq(tickets.number, number)));
  const [ticket] = o.lock ? await query.for("update") : await query;
  if (!ticket || !mayDo(user, "read", ticket.siteId)) throw new UserError("Ticket not found.");
  if (o.may && !mayDo(user, o.may, ticket.siteId)) throw new ForbiddenError();
  return ticket;
}
