import { eq, inArray, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/core/db/client";
import { deliveryLog, events, notifications } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import { jobRuns } from "@/core/jobs/schema";
import type { SiteData } from "@/core/modules/types";
import { eventEscalations, notificationRuleOverrides, notificationRules } from "@/core/notifications/schema";
import { siteAccess, siteIcons, siteLinks, siteOnboarding, sites } from "@/core/sites/schema";
import { teams } from "@/core/teams/schema";
import { moduleHooks } from "@/hooks";

/** The rows the core itself keeps of a site. After those of the modules, and the site last. */
const coreData: SiteData = {
  rows({ id }) {
    const ours = db.select({ id: events.id }).from(events).where(eq(events.siteId, id));
    return [
      { table: eventEscalations, where: inArray(eventEscalations.eventId, ours) },
      { table: deliveryLog, where: inArray(deliveryLog.eventId, ours) },
      { table: notifications, where: inArray(notifications.eventId, ours), what: "Notifications" },
      { table: inboxItems, where: or(eq(inboxItems.siteId, id), inArray(inboxItems.eventId, ours), sql`strpos(${inboxItems.href}, ${id}) > 0`)!, what: "Notifications" },
      { table: events, where: eq(events.siteId, id), what: "Alerts and other events" },
      { table: jobRuns, where: eq(jobRuns.siteId, id) },
      { table: notificationRuleOverrides, where: eq(notificationRuleOverrides.siteId, id) },
      { table: siteOnboarding, where: eq(siteOnboarding.siteId, id) },
      { table: siteIcons, where: eq(siteIcons.siteId, id) },
      { table: siteLinks, where: eq(siteLinks.siteId, id), what: "Links and designs" },
      { table: siteAccess, where: eq(siteAccess.siteId, id) },
      { table: sites, where: eq(sites.id, id) },
    ];
  },
  async unlink(tx, { id, workspaceId }) {
    await tx.update(notificationRules).set({ siteIds: sql`array_remove(${notificationRules.siteIds}, ${id}::uuid)` }).where(sql`${notificationRules.workspaceId} = ${workspaceId} and ${id}::uuid = any(${notificationRules.siteIds})`);
    await tx.update(teams).set({ siteIds: sql`array_remove(${teams.siteIds}, ${id}::uuid)` }).where(sql`${teams.workspaceId} = ${workspaceId} and ${id}::uuid = any(${teams.siteIds})`);
  },
};

/** Also of modules that are switched off: their rows are still there. */
export const siteData = (): SiteData[] => [...moduleHooks.flatMap((m) => (m.siteData ? [m.siteData] : [])), coreData];

export type SiteRef = { id: string; workspaceId: string };
/** In the order they have to go. */
export const rowsOf = (site: SiteRef) => siteData().flatMap((d) => d.rows(site));

/** One condition for each table, for tables that are in the list twice. */
export function byTable(site: SiteRef) {
  const all = new Map<ReturnType<typeof rowsOf>[number]["table"], SQL>();
  for (const { table, where } of rowsOf(site)) {
    const before = all.get(table);
    all.set(table, before ? or(before, where)! : where);
  }
  return all;
}
