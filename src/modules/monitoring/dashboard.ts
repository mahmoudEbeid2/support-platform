import { and, gte, lte, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import type { CurrentUser } from "@/core/permissions/can";
import { getSettings } from "@/core/settings/service";
import { DOWN_KINDS } from "./checks/meta";
import type { MonitoringSettings } from "./config";
import { healthScore } from "./health";
import { listProblems, openProblems, PROBLEM_DAYS } from "./open-problems";
import { average, DAY, HISTORY_DAYS, HOUR, loadHistory, loaded, loadTime, localDays, ofSites, ONLINE_DAYS, recentLoad, sum } from "./queries";
import { listRenewals } from "./renewals";
import { checkResults, domainInfo, snapshots, sslInfo } from "./schema";
import { listMonitoring } from "./service";

/** The open problems are counted this often, for the line. */
const PROBLEM_STEP = 6 * HOUR;

/** Everything on the dashboard, for the sites this user may see. */
export async function getDashboard(user: CurrentUser, now = new Date()) {
  const { timezone, id: workspaceId } = user.workspace;
  const [{ sites: list }, days, renewals, settings, problems] = await Promise.all([
    listMonitoring(user, {}, now),
    localDays(timezone, now),
    listRenewals(user, {}, now),
    getSettings<MonitoringSettings>(db, workspaceId, "monitoring"),
    listProblems(user, now),
  ]);
  const ids = list.map((s) => s.id);
  const t = now.getTime();
  const [midnight, tomorrow] = days.at(-1)!;
  const today = and(gte(checkResults.at, new Date(midnight)), lte(checkResults.at, now));
  // The clock on the wall, in the workspace's time zone.
  const local = sql`(${checkResults.at} at time zone ${timezone})`;

  const [byHour, byHalfHour, runs, { troubles, online }, domains, certificates, seen] = await Promise.all([
    recentLoad(ids, now),
    db
      .select({ slot: sql<number>`(extract(hour from ${local}) * 2 + floor(extract(minute from ${local}) / 30))::int`, ...loadTime })
      .from(checkResults)
      .where(and(loaded(ids), today))
      .groupBy(sql`1`),
    db
      .select({ hour: sql<number>`extract(hour from ${local})::int`, n: sql<number>`count(*)::int` })
      .from(checkResults)
      .where(and(ofSites(checkResults.siteId, ids), today))
      .groupBy(sql`1`),
    loadHistory(user, list, days, now),
    db.select({ siteId: domainInfo.siteId, at: domainInfo.checkedAt }).from(domainInfo).where(ofSites(domainInfo.siteId, ids)),
    db.select({ siteId: sslInfo.siteId, at: sslInfo.checkedAt }).from(sslInfo).where(ofSites(sslInfo.siteId, ids)),
    db
      .select({ siteId: snapshots.siteId, kind: snapshots.kind, at: snapshots.takenAt, missing: sql<number | null>`(${snapshots.summary}->>'missingCount')::int` })
      .from(snapshots)
      .where(ofSites(snapshots.siteId, ids)),
  ]);

  const active = list.filter((s) => s.status !== "paused");
  const activeIds = new Set(active.map((s) => s.id));

  /* ---------- Problems ---------- */

  const registrars = new Map(renewals.flatMap((r) => (r.kind === "domain" && r.registrar?.name ? [[r.name, r.registrar.name] as const] : [])));
  const open = openProblems(user, problems, now, (domain) => registrars.get(domain));
  const firstSite = Math.min(...list.map((s) => s.createdAt.getTime()));
  const openAt = (at: number) => new Set(problems.filter((p) => p.event.createdAt.getTime() <= at && (!p.event.resolvedAt || p.event.resolvedAt.getTime() > at)).map((p) => p.key)).size;
  const problemLine = Array.from({ length: (PROBLEM_DAYS * DAY) / PROBLEM_STEP + 1 }, (_, i) => t - PROBLEM_DAYS * DAY + i * PROBLEM_STEP).map((at) => (at < firstSite ? null : openAt(at)));

  /* ---------- Slow sites. The number and the bars are the same thing: sites with an open "slow" problem. ---------- */

  const slowSpells = troubles.filter((i) => i.kind === "slow" && activeIds.has(i.siteId));
  /** For the hour we are in, what is slow now. For the ones before, what was slow at any moment of it. */
  const slowIn = (from: number) => {
    if (from > t) return 0;
    const at = from + HOUR > t ? t : from;
    return new Set(slowSpells.filter((i) => i.startedAt.getTime() < from + HOUR && (!i.resolvedAt || i.resolvedAt.getTime() > at)).map((i) => i.siteId)).size;
  };
  const slowHours = Array.from({ length: Math.round((tomorrow - midnight) / HOUR) }, (_, h) => slowIn(midnight + h * HOUR));

  /* ---------- Checks, by what they look at. "Passing" means no open problem of that kind. ---------- */

  const openKinds = new Map<string, string[]>(active.map((s) => [s.id, s.problems.map((p) => p.kind)]));
  const recent = (at: Date | null) => !!at && t - at.getTime() < DAY + 2 * HOUR; // Some run once a day.
  const passing = (checked: (string | null)[], kinds: readonly string[]) => {
    const all = [...new Set(checked)].filter((id): id is string => !!id && activeIds.has(id));
    return { total: all.length, passing: all.filter((id) => !openKinds.get(id)!.some((k) => kinds.includes(k))).length };
  };
  const snap = (...kinds: string[]) => seen.filter((s) => kinds.includes(s.kind) && recent(s.at)).map((s) => s.siteId);
  const checks = {
    online: passing(active.filter((s) => recent(s.lastCheckedAt) && s.status !== "blocked").map((s) => s.id), DOWN_KINDS),
    domain: passing([...domains, ...certificates].filter((d) => recent(d.at)).map((d) => d.siteId), ["domain_status", "domain_lock", "domain_ns", "ssl", "expiry_domain"]),
    content: passing(snap("sitemap", "woo", "noindex"), ["sitemap_broken", "sitemap_pages", "woo", "woo_api", "noindex"]),
    dns: passing(snap("dns"), ["dns_a", "dns_mx"]),
  };

  /* ---------- The rest ---------- */

  const soon = renewals.filter((r) => r.daysLeft !== null && r.daysLeft > 0 && r.daysLeft <= 30);
  const watchedPages = active.flatMap((s) => s.pages ?? []);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit" }).format(now);
  const [hour, minute] = clock.split(":").map(Number);

  return {
    at: now,
    /** Sites on the dashboard, the paused ones too. */
    total: list.length,
    /** "10:15", in the workspace's time zone. */
    clock,
    health: healthScore(open, settings),
    load: {
      average: average(byHour),
      line: Array.from({ length: 24 }, (_, i) => average(byHour.filter((r) => r.ago === 23 - i))),
      /** Every half hour since midnight, local time. */
      today: Array.from({ length: 48 }, (_, i) => average(byHalfHour.filter((r) => r.slot === i))),
      /** How many of these have started. */
      started: hour! * 2 + Math.floor(minute! / 30) + 1,
    },
    online: {
      percent: online(),
      line: Array.from({ length: ONLINE_DAYS }, (_, i) => online(HISTORY_DAYS - ONLINE_DAYS + i, HISTORY_DAYS - ONLINE_DAYS + i + 1)),
    },
    problems: { open, line: list.length ? problemLine : [] },
    checks,
    kpis: {
      checksToday: { total: sum(runs.map((r) => r.n)), hours: Array.from({ length: 24 }, (_, h) => runs.find((r) => r.hour === h)?.n ?? 0) },
      slow: { sites: new Set(slowSpells.filter((i) => !i.resolvedAt || i.resolvedAt > now).map((i) => i.siteId)).size, limit: settings.slowSeconds, hours: slowHours },
      expiring: {
        total: soon.length,
        expired: renewals.filter((r) => r.daysLeft !== null && r.daysLeft <= 0).length,
        days: Array.from({ length: 30 }, (_, i) => soon.filter((r) => r.daysLeft === i + 1).length),
      },
      pages: { total: sum(watchedPages), missing: sum(seen.filter((s) => s.kind === "sitemap" && activeIds.has(s.siteId)).map((s) => s.missing ?? 0)), sites: watchedPages.sort((a, b) => b - a).slice(0, 24) },
    },
    glance: {
      total: active.length,
      working: active.filter((s) => s.status === "up" || s.status === "warning" || s.status === "critical").length,
      ssl: active.filter((s) => s.sslValid && s.sslDays !== null && s.sslDays > 7).length,
      sslUnknown: active.filter((s) => s.sslDays === null).length,
      domain: active.filter((s) => s.domainDays !== null && s.domainDays > 30).length,
      domainUnknown: active.filter((s) => s.domainDays === null).length,
    },
  };
}

/** The bars that stand out: clearly above the average, and always the slowest one. */
export function slowest(values: (number | null)[]) {
  const known = values.filter((v) => v !== null);
  if (!known.length) return [];
  const [mean, max] = [sum(known) / known.length, Math.max(...known)];
  return values.flatMap((v, i) => (v !== null && (v === max || v > mean * 1.5) ? [i] : []));
}
