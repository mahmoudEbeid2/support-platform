import { and, asc, eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { can, type CurrentUser } from "@/core/permissions/can";
import { siteAccess, siteLinks } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { formatDate } from "@/ui/format";
import { expiryDates } from "./next-expiry";
import { average, loadHistory, localDays, recentLoad } from "./queries";
import { quickLinks } from "./quick-links";
import { listSiteDates } from "./renewals";
import { listMonitoring } from "./service";
import { mainProblem, shortReason } from "./site-status";

/** Who works on which site, and the saved links. Internal, so only for the sites where this person may see that. */
async function listInternal(user: CurrentUser) {
  if (!can(user, "core.sites.internal")) return { team: [], links: [] };
  const [team, links] = await Promise.all([
    db
      .select({ siteId: siteAccess.siteId, id: users.id, name: users.name, email: users.email })
      .from(siteAccess)
      .innerJoin(users, eq(users.id, siteAccess.userId))
      .where(eq(siteAccess.workspaceId, user.workspace.id))
      .orderBy(asc(users.email)),
    db.select({ siteId: siteLinks.siteId, label: siteLinks.label, url: siteLinks.url }).from(siteLinks).where(and(eq(siteLinks.workspaceId, user.workspace.id))).orderBy(asc(siteLinks.position)),
  ]);
  return { team, links };
}

/** The table on the Sites page, and the quick view of each row. */
export async function getSitesList(user: CurrentUser, now = new Date()) {
  const { timezone } = user.workspace;
  const [{ sites: list }, days, { team, links }, renewals] = await Promise.all([listMonitoring(user, {}, now), localDays(timezone, now), listInternal(user), listSiteDates(user)]);
  const [load, { history }] = await Promise.all([recentLoad(list.map((s) => s.id), now, 24 * 60), loadHistory(user, list, days, now)]);
  const date = (d: Date | null) => d && formatDate(d, timezone, false);
  return {
    at: now,
    /** "24 Dec 2026", one for each entry in `days` below. */
    dates: days.map(([from]) => formatDate(new Date(from), timezone, false)),
    sites: list.map((s) => {
      const internal = can(user, "core.sites.internal", { siteId: s.id });
      const next = expiryDates([{ kind: "domain", expiresAt: s.domainExpiresAt }, { kind: "ssl", expiresAt: s.sslExpiresAt }, ...renewals.filter((r) => r.siteId === s.id)], now)[0];
      return {
        id: s.id, name: s.name, domain: s.domain, url: s.url, icon: s.icon, clientId: s.clientId, client: s.client,
        platform: s.platform, hasWoocommerce: s.hasWoocommerce,
        status: s.status,
        label: s.label, onlySlow: s.onlySlow, reason: shortReason(s, s.openProblems, s.pay?.at ?? s.registrar),
        downFor: s.status === "down" && s.downSince ? now.getTime() - s.downSince.getTime() : null,
        problem: mainProblem(s.openProblems),
        problems: s.openProblems.length,
        loadMs: average(load.filter((r) => r.siteId === s.id)),
        domainDays: s.domainDays, domainDate: date(s.domainExpiresAt), sslDays: s.sslDays, sslDate: date(s.sslExpiresAt),
        /** The nearest of the domain, the certificate and the other renewals. */
        next: next ? { label: next.label, days: next.days } : null,
        registrar: s.registrar, registrarUrl: s.registrarUrl, hosting: s.hosting,
        days: history.get(s.id)!.map((d) => d.status),
        /** Null for people who don't see the team. */
        team: internal ? team.filter((a) => a.siteId === s.id).map((a) => ({ id: a.id, name: a.name || a.email })) : null,
        links: internal ? quickLinks({ url: s.url, platform: s.platform, links: links.filter((l) => l.siteId === s.id), payUrl: s.pay?.url ?? null }) : null,
        canRun: s.status !== "paused" && can(user, "core.jobs.run", { siteId: s.id }),
      };
    }),
  };
}
export type SitesList = Awaited<ReturnType<typeof getSitesList>>;
