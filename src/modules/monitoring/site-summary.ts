import { authorize, type CurrentUser } from "@/core/permissions/can";
import { formatDate } from "@/ui/format";
import { expiryDates } from "./next-expiry";
import { average, loadHistory, localDays, recentLoad } from "./queries";
import { listSiteDates } from "./renewals";
import { listMonitoring } from "./service";

/** What the header of a site and its overview say: its status, open problems, days and dates. */
export async function getSiteSummary(user: CurrentUser, siteId: string, now = new Date()) {
  authorize(user, "monitoring.read", { siteId });
  const { timezone } = user.workspace;
  const [{ sites: [site] }, days, renewals] = await Promise.all([listMonitoring(user, { siteId }, now), localDays(timezone, now), listSiteDates(user, siteId)]);
  if (!site) return null;
  const [load, { history, online }] = await Promise.all([
    recentLoad([siteId], now, 30),
    loadHistory(user, [site], days, now),
  ]);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit" });
  return {
    at: now,
    status: site.status,
    label: site.label, onlySlow: site.onlySlow,
    downFor: site.status === "down" && site.downSince ? now.getTime() - site.downSince.getTime() : null,
    lastCheckedAt: site.lastCheckedAt,
    loadMs: average(load),
    /** The last 24 hours in half hours, the oldest first. */
    load: Array.from({ length: 48 }, (_, i) => ({ label: clock.format(now.getTime() - (48 - i) * 30 * 60_000), value: average(load.filter((r) => r.ago === 47 - i)) })),
    online: online(),
    days: history.get(siteId)!.map((d, i) => ({ date: formatDate(new Date(days[i]![0]), timezone, false), status: d.status })),
    domainDays: site.domainDays, sslDays: site.sslDays,
    /** What expires, the nearest first. */
    dates: expiryDates([{ kind: "domain", expiresAt: site.domainExpiresAt }, { kind: "ssl", expiresAt: site.sslExpiresAt }, ...renewals], now),
    pages: site.pages, products: site.products,
    problems: site.openProblems,
  };
}
