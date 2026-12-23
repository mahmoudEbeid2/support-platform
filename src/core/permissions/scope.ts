import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { sites } from "@/core/sites/schema";
import type { CurrentUser } from "./can";

/** WHERE condition limiting a query on `sites` to what this user may see. */
export function siteScope(user: CurrentUser): SQL {
  const tenant = eq(sites.workspaceId, user.workspace.id);
  if (user.siteScope === "all") return tenant;
  if (user.siteIds.size === 0) return sql`false`;
  return and(tenant, inArray(sites.id, [...user.siteIds]))!;
}
