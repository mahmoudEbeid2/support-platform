import { and, asc, eq, gt, gte, inArray, isNotNull, isNull, lte, or, sql } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { jobRuns } from "@/core/jobs/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { DOWN_KINDS } from "./checks/meta";
import { pausedSpans, siteDays, type Span } from "./history";
import { checkResults, incidents } from "./schema";

/** Shared by the dashboard, the list of sites and the page of one site, so they always show the same numbers. */

export const HOUR = 3_600_000;
export const DAY = 24 * HOUR;
export const HISTORY_DAYS = 90;
export const ONLINE_DAYS = 30;

export const ofSites = (column: AnyPgColumn, ids: string[]) => (ids.length ? inArray(column, ids) : sql`false`);
export const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
export const average = (rows: { sum: number; n: number }[]) => {
  const n = sum(rows.map((r) => r.n));
  return n ? sum(rows.map((r) => r.sum)) / n : null;
};

/** Local days, the oldest first, the last one is today. A day can have 23 or 25 hours. */
export async function localDays(timezone: string, now: Date, count = HISTORY_DAYS): Promise<Span[]> {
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

/** Homepages that loaded. An error page is not a load time. */
export const loaded = (ids: string[]) =>
  and(ofSites(checkResults.siteId, ids), eq(checkResults.check, "http"), eq(checkResults.ok, true), isNotNull(checkResults.ms));
export const loadTime = { sum: sql<number>`sum(${checkResults.ms})::float8`, n: sql<number>`count(*)::int` };

/** Load times of the last 24 hours, or of another `span`, per site and per `minutes`. `ago` counts back from now: 0 is the newest. */
export const recentLoad = (ids: string[], now: Date, minutes = 60, span = DAY) =>
  db
    .select({
      siteId: checkResults.siteId,
      ago: sql<number>`floor(extract(epoch from ${now.toISOString()}::timestamptz - ${checkResults.at}) / ${minutes * 60}::int)::int`,
      ...loadTime,
    })
    .from(checkResults)
    .where(and(loaded(ids), gt(checkResults.at, new Date(now.getTime() - span)), lte(checkResults.at, now)))
    .groupBy(sql`1, 2`);

/** When a site wasn't live, from what people did with it. Those days don't count. */
function notLive(log: { action: string; data: unknown; at: Date }[]) {
  let paused = false;
  let stage: unknown = "live";
  return log.map(({ action, data, at }) => {
    const change = (data as { stage?: string | { to?: string } } | null)?.stage;
    if (action === "site.pause" || action === "site.resume") paused = action === "site.pause";
    else if (action !== "site.create" || change) stage = typeof change === "string" ? change : change?.to;
    return { paused: paused || stage !== "live", at: at.getTime() };
  });
}

/** The days of each site, and the incidents they come from. False alarms are not in either. */
export async function loadHistory(user: CurrentUser, list: { id: string; createdAt: Date }[], days: Span[], now: Date) {
  const { timezone, id: workspaceId } = user.workspace;
  const ids = list.map((s) => s.id);
  const t = now.getTime();
  const start = new Date(days[0]![0]);
  const [troubles, checkDays, pauses] = await Promise.all([
    db
      .select({ siteId: incidents.siteId, kind: incidents.kind, startedAt: incidents.startedAt, resolvedAt: incidents.resolvedAt })
      .from(incidents)
      .where(and(eq(incidents.workspaceId, workspaceId), ofSites(incidents.siteId, ids), isNull(incidents.falseAlarmAt), lte(incidents.startedAt, now), or(isNull(incidents.resolvedAt), gt(incidents.resolvedAt, start)))),
    // Kept forever, unlike the single results. Null: a run over all the sites.
    db
      .selectDistinct({ day: sql<string>`to_char(${jobRuns.startedAt} at time zone ${timezone}, 'YYYY-MM-DD')`, siteId: jobRuns.siteId })
      .from(jobRuns)
      .where(and(eq(jobRuns.workspaceId, workspaceId), eq(jobRuns.job, "monitoring.uptime"), inArray(jobRuns.status, ["success", "partial"]), gte(jobRuns.startedAt, start))),
    ids.length
      ? db
          .select({ siteId: activityLog.targetId, action: activityLog.action, data: activityLog.data, at: activityLog.createdAt })
          .from(activityLog)
          .where(and(eq(activityLog.workspaceId, workspaceId), eq(activityLog.targetType, "site"), inArray(activityLog.targetId, ids), inArray(activityLog.action, ["site.create", "site.stage", "site.go_live", "site.pause", "site.resume"])))
          .orderBy(asc(activityLog.createdAt))
      : [],
  ]);
  const dayKey = new Intl.DateTimeFormat("en-CA", { timeZone: timezone, year: "numeric", month: "2-digit", day: "2-digit" });
  const keys = days.map(([from]) => dayKey.format(from));
  const checkedOn = new Set(checkDays.map((d) => `${d.day}:${d.siteId ?? ""}`));
  const isDown = (i: { kind: string }) => DOWN_KINDS.includes(i.kind);
  const span = (i: (typeof troubles)[number]): Span => [i.startedAt.getTime(), i.resolvedAt?.getTime() ?? t];
  const history = new Map(
    list.map((s) => {
      const own = troubles.filter((i) => i.siteId === s.id);
      return [
        s.id,
        siteDays(
          {
            createdAt: s.createdAt.getTime(),
            down: own.filter(isDown).map(span),
            // An expiry date is not a problem with how the site works.
            trouble: own.filter((i) => !isDown(i) && !i.kind.startsWith("expiry_")).map(span),
            paused: pausedSpans(notLive(pauses.filter((p) => p.siteId === s.id)), t),
          },
          days,
          (i) => checkedOn.has(`${keys[i]}:`) || checkedOn.has(`${keys[i]}:${s.id}`),
          t,
        ),
      ] as const;
    }),
  );
  /** Percent of the watched time, from day `from` to before day `to`. */
  const online = (from = HISTORY_DAYS - ONLINE_DAYS, to = HISTORY_DAYS) => {
    const part = [...history.values()].flatMap((h) => h.slice(from, to));
    const watched = sum(part.map((d) => d.watched));
    // Rounded down, so it is only 100 when nothing was ever down.
    return watched ? Math.floor((1 - sum(part.map((d) => d.down)) / watched) * 10_000) / 100 : null;
  };
  return { history, troubles, online };
}
