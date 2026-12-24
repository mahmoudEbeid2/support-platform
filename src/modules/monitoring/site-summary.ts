import { authorize, type CurrentUser } from "@/core/permissions/can";
import { formatDate } from "@/ui/format";
import { expiryDates } from "./next-expiry";
import { average, loadHistory, localDays, recentLoad, sum } from "./queries";
import { listSiteDates } from "./renewals";
import { listMonitoring } from "./service";

/** What the header of a site and its overview say: its status, open problems, days and dates. */
export async function getSiteSummary(user: CurrentUser, siteId: string, now = new Date()) {
  authorize(user, "monitoring.read", { siteId });
  const { timezone } = user.workspace;
  const [{ sites: [site] }, days, renewals] = await Promise.all([listMonitoring(user, { siteId }, now), localDays(timezone, now), listSiteDates(user, siteId)]);
  if (!site) return null;
  const [load, { history, online, troubles }] = await Promise.all([
    recentLoad([siteId], now, 24 * 60),
    loadHistory(user, [site], days, now),
  ]);
  return {
    at: now,
    status: site.status,
    label: site.label, onlySlow: site.onlySlow,
    downFor: site.status === "down" && site.downSince ? now.getTime() - site.downSince.getTime() : null,
    lastCheckedAt: site.lastCheckedAt,
    loadMs: average(load),
    online: online(),
    days: history.get(siteId)!.map((d, i) => ({ date: formatDate(new Date(days[i]![0]), timezone, false), status: d.status })),
    /** In the same 90 days. */
    downMs: sum(history.get(siteId)!.map((d) => d.down)),
    incidents: troubles.length,
    domainDays: site.domainDays, sslDays: site.sslDays,
    /** What expires, the nearest first. */
    dates: expiryDates([{ kind: "domain", expiresAt: site.domainExpiresAt }, { kind: "ssl", expiresAt: site.sslExpiresAt }, ...renewals], now),
    pages: site.pages, products: site.products,
    problems: site.openProblems,
  };
}
