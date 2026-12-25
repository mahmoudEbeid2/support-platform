import { and, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { chatMessages } from "./schema";

/** General is about the whole workspace, so people limited to some sites don't see it. */
export const mayDo = (user: CurrentUser, action: "read" | "write", siteId: string | null) =>
  siteId ? can(user, `chat.${action}`, { siteId }) : canEverywhere(user, `chat.${action}`);

/** WHERE condition: the messages this person may read. */
export function messageScope(user: CurrentUser): SQL {
  if (!can(user, "chat.read")) return sql`false`;
  const tenant = eq(chatMessages.workspaceId, user.workspace.id);
  if (user.siteScope === "all") return and(tenant, or(isNull(chatMessages.siteId), sql`exists (select 1 from ${sites} s where s.id = ${chatMessages.siteId} and s.archived_at is null)`))!;
  return user.siteIds.size ? and(tenant, inArray(chatMessages.siteId, [...user.siteIds]))! : sql`false`;
}

export interface Channel { siteId: string | null; name: string; domain: string | null; url: string | null }

/** Same answer for "doesn't exist" and "not yours". */
export async function findChannel(ex: Executor, user: CurrentUser, siteId: string | null, action: "read" | "write" = "read"): Promise<Channel> {
  if (!mayDo(user, "read", siteId)) throw new UserError("Channel not found.");
  if (!mayDo(user, action, siteId)) throw new ForbiddenError();
  if (!siteId) return { siteId, name: "General", domain: null, url: null };
  const [site] = await ex.select({ name: sites.name, domain: sites.domain, url: sites.url }).from(sites).where(and(eq(sites.id, siteId), siteScope(user), isNull(sites.archivedAt)));
  if (!site) throw new UserError("Channel not found.");
  return { siteId, ...site };
}
