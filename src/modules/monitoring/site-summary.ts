import { authorize, type CurrentUser } from "@/core/permissions/can";
import { formatDate } from "@/ui/format";
import { average, loadHistory, localDays, recentLoad } from "./queries";
import { listMonitoring } from "./service";

/** The numbers above the tabs of a site, its open problems and its days. */
export async function getSiteSummary(user: CurrentUser, siteId: string, now = new Date()) {
  authorize(user, "monitoring.read", { siteId });
  const { timezone } = user.workspace;
  const [{ sites: [site] }, days] = await Promise.all([listMonitoring(user, { siteId }, now), localDays(timezone, now)]);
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
    bought: { registrar: site.registrar, url: site.registrarUrl, reseller: site.reseller, pay: site.pay },
    pages: site.pages, products: site.products,
    problems: site.openProblems,
  };
}
