import { and, asc, desc, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { mayAck } from "@/core/events/inbox";
import { events } from "@/core/events/schema";
import { jobRuns } from "@/core/jobs/schema";
import { canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { getSettings } from "@/core/settings/service";
import { siteAccess, sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { getModule } from "@/registry";
import { formatDate } from "@/ui/format";
import type { MonitoringSettings } from "./config";
import { EXPIRING_DAYS, healthScore } from "./health";
import { pausedSpans, siteDays, type DayStatus, type Span } from "./history";
import { problemGroup, problemKey, problemText, type ProblemGroup } from "./problem-text";
import { listRenewals } from "./renewals";
import { checkResults, domainInfo, incidents, snapshots, sslInfo } from "./schema";
import { listMonitoring } from "./service";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const HISTORY_DAYS = 90;
const ONLINE_DAYS = 30;
const PROBLEM_DAYS = 7;
/** The open problems are counted this often, for the line. */
const PROBLEM_STEP = 6 * HOUR;

const DOWN_KINDS = ["dns", "http", "wp_error"];

/** Local days, the oldest first, the last one is today. A day can have 23 or 25 hours. */
async function localDays(timezone: string, now: Date, count: number): Promise<Span[]> {
  const { rows } = await db.execute<{ from: string; to: string }>(sql`
    with days as (
      select generate_series(
        date_trunc('day', ${now.toISOString()}::timestamptz at time zone ${timezone}) - make_interval(days => ${count - 1}),
        date_trunc('day', ${now.toISOString()}::timestamptz at time zone ${timezone}),
        interval '1 day'
      ) as d
    )
    select extract(epoch from d at time zone ${timezone}) * 1000 as "from",
           extract(epoch from (d + interval '1 day') at time zone ${timezone}) * 1000 as "to"
    from days order by d`);
  return rows.map((r) => [Number(r.from), Number(r.to)]);
}

const average = (rows: { sum: number; n: number }[]) => {
  const n = rows.reduce((t, r) => t + r.n, 0);
  return n ? rows.reduce((t, r) => t + r.sum, 0) / n : null;
};
const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);

export interface OpenProblem {
  id: string;
  group: ProblemGroup;
  tone: "bad" | "warn";
  title: string;
  text: string;
  site: { id: string; name: string; domain: string } | null;
  canAck: boolean;
  acked: boolean;
  /** Only for people who may acknowledge. */
  ackedBy: string | null;
}

/** Everything on the dashboard, for the sites this user may see. */
export async function getDashboard(user: CurrentUser, now = new Date()) {
  const { timezone, id: workspaceId } = user.workspace;
  const [{ sites: list }, days, renewals, settings] = await Promise.all([
    listMonitoring(user),
    localDays(timezone, now, HISTORY_DAYS),
    listRenewals(user, {}, now),
    getSettings<MonitoringSettings>(db, workspaceId, "monitoring"),
  ]);
  const ids = list.map((s) => s.id);
  const t = now.getTime();
  const today = new Date(days.at(-1)![0]);
  const ofSites = (column: AnyPgColumn) =>
    ids.length ? inArray(column, ids) : sql`false`;
  // Clock on the wall, in the workspace's time zone.
  const local = sql`(${checkResults.at} at time zone ${timezone})`;
  const loaded = and(ofSites(checkResults.siteId), eq(checkResults.check, "http"), eq(checkResults.ok, true), isNotNull(checkResults.ms));
  const loadTime = { sum: sql<number>`sum(${checkResults.ms})::float8`, n: sql<number>`count(*)::int` };

  const [byHour, byHalfHour, runs, troubles, checkDays, pauses, problems, domains, certificates, seen] = await Promise.all([
    db
      .select({ siteId: checkResults.siteId, hoursAgo: sql<number>`floor(extract(epoch from ${now.toISOString()}::timestamptz - ${checkResults.at}) / 3600)::int`, ...loadTime })
      .from(checkResults)
      .where(and(loaded, gt(checkResults.at, new Date(t - DAY)), lte(checkResults.at, now)))
      .groupBy(sql`1, 2`),
    db
      .select({ slot: sql<number>`(extract(hour from ${local}) * 2 + floor(extract(minute from ${local}) / 30))::int`, ...loadTime })
      .from(checkResults)
      .where(and(loaded, gte(checkResults.at, today), lte(checkResults.at, now)))
      .groupBy(sql`1`),
    db
      .select({
        hour: sql<number>`extract(hour from ${local})::int`,
        n: sql<number>`count(*)::int`,
        slow: sql<number>`(count(*) filter (where ${checkResults.check} = 'slow' and not ${checkResults.ok}))::int`,
      })
      .from(checkResults)
      .where(and(ofSites(checkResults.siteId), gte(checkResults.at, today), lte(checkResults.at, now)))
      .groupBy(sql`1`),
    db
      .select({ siteId: incidents.siteId, kind: incidents.kind, startedAt: incidents.startedAt, resolvedAt: incidents.resolvedAt })
      .from(incidents)
      .where(and(eq(incidents.workspaceId, workspaceId), ofSites(incidents.siteId), or(isNull(incidents.resolvedAt), gt(incidents.resolvedAt, new Date(days[0]![0]))))),
    // Kept forever, unlike the single results. Null: a run over all the sites.
    db
      .selectDistinct({ day: sql<string>`to_char(${jobRuns.startedAt} at time zone ${timezone}, 'YYYY-MM-DD')`, siteId: jobRuns.siteId })
      .from(jobRuns)
      .where(and(eq(jobRuns.workspaceId, workspaceId), eq(jobRuns.job, "monitoring.uptime"), inArray(jobRuns.status, ["success", "partial"]), gte(jobRuns.startedAt, new Date(days[0]![0])))),
    ids.length
      ? db
          .select({ siteId: activityLog.targetId, action: activityLog.action, at: activityLog.createdAt })
          .from(activityLog)
          .where(and(eq(activityLog.workspaceId, workspaceId), eq(activityLog.targetType, "site"), inArray(activityLog.targetId, ids), inArray(activityLog.action, ["site.pause", "site.resume"])))
          .orderBy(asc(activityLog.createdAt))
      : [],
    listProblems(user, now),
    db.select({ siteId: domainInfo.siteId, at: domainInfo.checkedAt }).from(domainInfo).where(ofSites(domainInfo.siteId)),
    db.select({ siteId: sslInfo.siteId, at: sslInfo.checkedAt }).from(sslInfo).where(ofSites(sslInfo.siteId)),
    db
      .select({ siteId: snapshots.siteId, kind: snapshots.kind, at: snapshots.takenAt, missing: sql<number | null>`(${snapshots.summary}->>'missingCount')::int` })
      .from(snapshots)
      .where(ofSites(snapshots.siteId)),
  ]);

  const active = list.filter((s) => s.status !== "paused");
  const activeIds = new Set(active.map((s) => s.id));

  /* ---------- Problems. A paused site only keeps its expiry dates: it still has to be paid for. ---------- */

  const counts = (p: { group: ProblemGroup; siteId: string | null }) => p.group === "expiry" || !p.siteId || activeIds.has(p.siteId);
  const wanted = problems.filter(counts);
  const registrars = new Map(renewals.flatMap((r) => (r.kind === "domain" && r.registrar?.name ? [[r.name, r.registrar.name] as const] : [])));
  const open = latest(wanted.filter((p) => !p.event.resolvedAt))
    .map(({ event, group, site, ackedBy }): OpenProblem => {
      const allowed = mayAck(user, "monitoring", event);
      return {
        id: event.id, group, site,
        tone: event.severity === "critical" ? "bad" : "warn",
        ...problemText(event, { now, date: (d) => formatDate(d, timezone, false), registrar: registrars.get(String(event.payload.name)) }),
        canAck: allowed && !event.ackedAt,
        acked: !!event.ackedAt,
        ackedBy: allowed && event.ackedAt ? ackedBy : null,
      };
    })
    .sort((a, b) => Number(a.acked) - Number(b.acked) || Number(b.group === "down") - Number(a.group === "down") || Number(b.tone === "bad") - Number(a.tone === "bad"));
  const firstSite = Math.min(...list.map((s) => s.createdAt.getTime()));
  const openAt = (at: number) => new Set(wanted.filter((p) => p.event.createdAt.getTime() <= at && (!p.event.resolvedAt || p.event.resolvedAt.getTime() > at)).map((p) => p.key)).size;
  const problemLine = Array.from({ length: (PROBLEM_DAYS * DAY) / PROBLEM_STEP + 1 }, (_, i) => t - PROBLEM_DAYS * DAY + i * PROBLEM_STEP).map((at) => (at < firstSite ? null : openAt(at)));

  /* ---------- Uptime ---------- */

  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const keys = days.map(([from]) => dayKey.format(from));
  const checkedOn = new Set(checkDays.map((d) => `${d.day}:${d.siteId ?? ""}`));
  const span = (i: (typeof troubles)[number]): Span => [i.startedAt.getTime(), i.resolvedAt?.getTime() ?? t];
  const history = new Map(
    list.map((s) => {
      const own = troubles.filter((i) => i.siteId === s.id);
      const isDown = (i: { kind: string }) => DOWN_KINDS.includes(i.kind);
      return [
        s.id,
        siteDays(
          {
            createdAt: s.createdAt.getTime(),
            down: own.filter(isDown).map(span),
            // An expiry date is not a problem with how the site works.
            trouble: own.filter((i) => !isDown(i) && !i.kind.startsWith("expiry_")).map(span),
            paused: pausedSpans(pauses.filter((p) => p.siteId === s.id).map((p) => ({ paused: p.action === "site.pause", at: p.at.getTime() })), t),
          },
          days,
          (i) => checkedOn.has(`${keys[i]}:`) || checkedOn.has(`${keys[i]}:${s.id}`),
          t,
        ),
      ] as const;
    }),
  );
  const online = (from: number, to: number) => {
    const part = [...history.values()].flatMap((h) => h.slice(from, to));
    const watched = sum(part.map((d) => d.watched));
    // Rounded down, so it is only 100 when nothing was ever down.
    return watched ? Math.floor((1 - sum(part.map((d) => d.down)) / watched) * 10_000) / 100 : null;
  };
  const firstOnline = HISTORY_DAYS - ONLINE_DAYS;

  /* ---------- Checks, by what they look at. "Passing" means no open problem of that kind. ---------- */

  const openKinds = new Map<string, string[]>(active.map((s) => [s.id, s.problems.map((p) => p.kind)]));
  const recent = (at: Date | null) => !!at && t - at.getTime() < DAY + 2 * HOUR; // Some run once a day.
  const passing = (checked: (string | null)[], kinds: string[]) => {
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

  const hours = Array.from({ length: 24 }, (_, h) => runs.find((r) => r.hour === h));
  const soon = renewals.filter((r) => r.daysLeft !== null && r.daysLeft > 0 && r.daysLeft <= 30);
  const expired = renewals.filter((r) => r.daysLeft !== null && r.daysLeft <= 0).length;
  const watchedPages = list.filter((s) => s.pages !== null && activeIds.has(s.id)).map((s) => s.pages!);

  return {
    at: now,
    health: healthScore(
      {
        sitesDown: active.filter((s) => s.status === "down").length,
        warnings: open.filter((p) => p.group === "other").length,
        expiring: renewals.filter((r) => r.daysLeft !== null && r.daysLeft > 0 && r.daysLeft <= EXPIRING_DAYS).map((r) => ({ name: r.name, daysLeft: r.daysLeft! })),
        expired,
      },
      settings,
    ),
    load: {
      average: average(byHour),
      line: Array.from({ length: 24 }, (_, i) => average(byHour.filter((r) => r.hoursAgo === 23 - i))),
      /** Every half hour since midnight. */
      today: Array.from({ length: 48 }, (_, i) => average(byHalfHour.filter((r) => r.slot === i))),
    },
    online: {
      percent: online(firstOnline, HISTORY_DAYS),
      line: Array.from({ length: ONLINE_DAYS }, (_, i) => online(firstOnline + i, firstOnline + i + 1)),
    },
    problems: { open, line: list.length ? problemLine : [] },
    checks,
    kpis: {
      checksToday: { total: sum(runs.map((r) => r.n)), hours: hours.map((h) => h?.n ?? 0) },
      slow: { sites: active.filter((s) => s.problems.some((p) => p.kind === "slow")).length, limit: settings.slowSeconds, hours: hours.map((h) => h?.slow ?? 0) },
      expiring: { total: soon.length, expired, days: Array.from({ length: 30 }, (_, i) => soon.filter((r) => r.daysLeft === i + 1).length) },
      pages: { total: sum(watchedPages), missing: sum(seen.filter((s) => s.kind === "sitemap" && activeIds.has(s.siteId)).map((s) => s.missing ?? 0)), sites: [...watchedPages].sort((a, b) => b - a).slice(0, 24) },
    },
    glance: {
      total: active.length,
      working: active.filter((s) => s.status === "up" || s.status === "warning").length,
      ssl: active.filter((s) => s.sslValid && s.sslDays !== null && s.sslDays > EXPIRING_DAYS).length,
      sslUnknown: active.filter((s) => s.sslDays === null).length,
      domain: active.filter((s) => s.domainDays !== null && s.domainDays > 30).length,
      domainUnknown: active.filter((s) => s.domainDays === null).length,
    },
    /** "24 Dec 2026", one for each letter in `days` below. */
    dates: days.map(([from]) => formatDate(new Date(from), timezone, false)),
    sites: list.map((s) => ({
      id: s.id, name: s.name, domain: s.domain, clientId: s.clientId, client: s.client,
      status: s.status,
      /** Its only problem is that it is slow. */
      onlySlow: s.problems.length > 0 && s.problems.every((p) => p.kind === "slow"),
      downFor: s.status === "down" && s.downSince ? t - s.downSince.getTime() : null,
      loadMs: average(byHour.filter((r) => r.siteId === s.id)),
      domainDays: s.domainDays, sslDays: s.sslDays, registrar: s.registrar, hosting: s.hosting,
      days: history.get(s.id)!.map((d) => d.status satisfies DayStatus),
    })),
  };
}
export type Dashboard = Awaited<ReturnType<typeof getDashboard>>;

type ProblemRow = Awaited<ReturnType<typeof listProblems>>[number];

/** One row per problem: the newest alert about it. */
const latest = (rows: ProblemRow[]) => [...new Map([...rows].reverse().map((r) => [r.key, r])).values()].sort((a, b) => a.event.createdAt.getTime() - b.event.createdAt.getTime());

/** Problems that were open at any time in the last week, the newest first. */
async function listProblems(user: CurrentUser, now: Date) {
  // A reminder repeats a problem that is on the list already.
  const types = Object.entries(getModule("monitoring")!.events).filter(([type, def]) => def.ackPermission && type !== "monitoring.reminder").map(([type]) => type);
  const rows = await db
    .select({ event: events, site: { id: sites.id, name: sites.name, domain: sites.domain }, name: users.name, email: users.email })
    .from(events)
    .leftJoin(sites, eq(sites.id, events.siteId))
    .leftJoin(users, eq(users.id, events.ackedBy))
    .where(
      and(
        eq(events.workspaceId, user.workspace.id),
        eq(events.module, "monitoring"),
        inArray(events.type, types),
        isNull(sites.archivedAt),
        or(isNull(events.resolvedAt), gt(events.resolvedAt, new Date(now.getTime() - PROBLEM_DAYS * DAY))),
        // Events without a site are about the system, so limited roles don't see them.
        user.siteScope === "all" ? or(isNull(events.siteId), siteScope(user)) : siteScope(user),
      ),
    )
    .orderBy(desc(events.createdAt));
  return rows.map(({ event, site, name, email }) => ({ event, site, siteId: event.siteId, key: problemKey(event), group: problemGroup(event.type), ackedBy: name || email }));
}

/** Who works on which site, for the filter. Internal, so only for those who manage the teams. */
export async function listAssignments(user: CurrentUser) {
  if (!canEverywhere(user, "core.sites.write")) return [];
  return db.select({ siteId: siteAccess.siteId, userId: siteAccess.userId }).from(siteAccess).where(eq(siteAccess.workspaceId, user.workspace.id));
}

/** The bars that stand out: clearly above the average of the day, and always the slowest one. */
export function slowest(values: (number | null)[]) {
  const known = values.filter((v) => v !== null);
  if (!known.length) return [];
  const [mean, max] = [sum(known) / known.length, Math.max(...known)];
  return values.flatMap((v, i) => (v !== null && (v === max || v > mean * 1.5) ? [i] : []));
}
