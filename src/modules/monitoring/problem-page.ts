import { and, eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { showPages } from "@/core/pages/findings";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { isUuid } from "@/core/validation";
import { sentence, shortTitle } from "./problem-text";
import { incidents } from "./schema";

/** One problem of a site, open or over, with every page it is about. */
export async function getProblem(user: CurrentUser, siteId: string, id: string) {
  authorize(user, "monitoring.read", { siteId });
  const [row] = isUuid(id)
    ? await db.select({ incident: incidents }).from(incidents).innerJoin(sites, eq(sites.id, incidents.siteId)).where(and(eq(incidents.id, id), eq(incidents.siteId, siteId), siteScope(user)))
    : [];
  if (!row) throw new UserError("Problem not found.");
  const { kind, cause, startedAt, resolvedAt, falseAlarmAt, findings } = row.incident;
  return { id, kind, title: shortTitle(kind), cause: sentence(cause), startedAt, resolvedAt, falseAlarm: falseAlarmAt !== null, pages: showPages(findings?.pages ?? []), total: findings?.total ?? 0 };
}
