import { eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteAccess } from "@/core/sites/schema";
import { formatDate } from "@/ui/format";
import { siteReason } from "./problem-text";
import { average, loadHistory, localDays, recentLoad } from "./queries";
import { listMonitoring } from "./service";

/** Who works on which site, for the filter. Internal, so only for those who manage the teams. */
async function listAssignments(user: CurrentUser) {
  if (!canEverywhere(user, "core.sites.write")) return [];
  return db.select({ siteId: siteAccess.siteId, userId: siteAccess.userId }).from(siteAccess).where(eq(siteAccess.workspaceId, user.workspace.id));
}

/** The table on the Sites page. */
export async function getSitesList(user: CurrentUser, now = new Date()) {
  const { timezone } = user.workspace;
  const [{ sites: list }, days, assigned] = await Promise.all([listMonitoring(user), localDays(timezone, now), listAssignments(user)]);
  const [load, { history }] = await Promise.all([recentLoad(list.map((s) => s.id), now, 24 * 60), loadHistory(user, list, days, now)]);
  return {
    at: now,
    /** "24 Dec 2026", one for each entry in `days` below. */
    dates: days.map(([from]) => formatDate(new Date(from), timezone, false)),
    sites: list.map((s) => ({
      id: s.id, name: s.name, domain: s.domain, clientId: s.clientId, client: s.client,
      platform: s.platform, hasWoocommerce: s.hasWoocommerce,
      status: s.status,
      /** Its only problem is that it is slow. */
      onlySlow: s.problems.length > 0 && s.problems.every((p) => p.kind === "slow"),
      reason: s.status === "down" || s.status === "warning" ? siteReason(s.problems) : null,
      downFor: s.status === "down" && s.downSince ? now.getTime() - s.downSince.getTime() : null,
      loadMs: average(load.filter((r) => r.siteId === s.id)),
      domainDays: s.domainDays, sslDays: s.sslDays, registrar: s.registrar, hosting: s.hosting,
      days: history.get(s.id)!.map((d) => d.status),
      userIds: assigned.filter((a) => a.siteId === s.id).map((a) => a.userId),
    })),
  };
}
export type SitesList = Awaited<ReturnType<typeof getSitesList>>;
