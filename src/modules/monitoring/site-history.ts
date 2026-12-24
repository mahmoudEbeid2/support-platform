import { and, desc, eq, inArray, isNotNull, not, notInArray, or, sql } from "drizzle-orm";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { listSiteEvents } from "@/core/events/inbox";
import { events } from "@/core/events/schema";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { users } from "@/core/users/schema";
import { siteEventText } from "./problem-text";
import { incidents, renewals } from "./schema";

export const HISTORY_SHOWS = ["problems", "team", "renewals", "tickets", "work"] as const;
export type HistoryShow = (typeof HISTORY_SHOWS)[number];

interface Base { id: string; at: Date }
/** What our checks noticed. */
export interface HistoryEvent extends Base { by: "checks"; tone: "ok" | "warn" | "bad" | "off"; title: string; text: string | null; /** Null `by`: for people who don't see the team. */ falseAlarm: { by: string | null } | null }
/** What someone did. */
export interface HistoryAction extends Base {
  by: "person";
  person: string;
  action: string;
  target: string | null;
  data: Record<string, unknown> | null;
  /** Of "I'm on it": which problem. */
  problem: string | null;
}
export type HistoryEntry = HistoryEvent | HistoryAction;

/**
 * Joins lists that are each the newest first. `end` is how far back a list was
 * read when there is more of it: nothing older can be shown yet, or something
 * in between would be missing.
 */
export function mergeHistory<T extends Base>(lists: { entries: T[]; end: Date | null }[], limit: number) {
  const from = Math.max(-Infinity, ...lists.flatMap((l) => l.end?.getTime() ?? []));
  const all = lists.flatMap((l) => l.entries).filter((e) => e.at.getTime() >= from).sort((a, b) => b.at.getTime() - a.at.getTime());
  return { entries: all.slice(0, limit), more: all.length > limit || from > -Infinity };
}

const RENEWED = "monitoring.expiry_renewed";
/** Events that say that an incident began. */
const STARTS = ["monitoring.site_down", "monitoring.site_blocked", "monitoring.check_failing", "monitoring.check_critical"];
/** What other modules write to the log about a site, and who may see it. */
const OTHERS = { tickets: { target: "ticket", permission: "tickets.read" }, work: { target: "worklog", permission: "worklog.read" } } as const;
const isOther = (show: HistoryShow | null): show is keyof typeof OTHERS => show !== null && show in OTHERS;
const aboutRenewals = or(sql`${activityLog.action} like 'renewal.%'`, eq(activityLog.action, "monitoring.manual_expiry"))!;

async function listEvents(user: CurrentUser, site: { id: string; domain: string }, show: HistoryShow | null, limit: number, seesTeam: boolean) {
  const rows = await listSiteEvents(user, site, {
    limit,
    // A reminder says again what is on the list already.
    except: ["monitoring.reminder", ...(show === "problems" ? [RENEWED] : [])],
    only: show === "renewals" ? [RENEWED] : undefined,
  });
  // The alert of an incident has its check and its start.
  const alarms = await db
    .select({ kind: incidents.kind, startedAt: incidents.startedAt, name: users.name, email: users.email })
    .from(incidents)
    .leftJoin(users, eq(users.id, incidents.falseAlarmBy))
    .where(and(eq(incidents.siteId, site.id), isNotNull(incidents.falseAlarmAt)));
  const falseAlarm = (type: string, p: Record<string, unknown>) => {
    if (!STARTS.includes(type)) return null;
    const alarm = alarms.find((a) => a.kind === p.check && a.startedAt.toISOString() === p.since);
    return alarm ? { by: seesTeam ? alarm.name || alarm.email : null } : null;
  };
  return {
    end: rows.length === limit ? rows.at(-1)!.at : null,
    entries: rows
      // The person who renewed it by hand is on the list too, with the same date.
      .filter((e) => !(seesTeam && e.type === RENEWED && e.payload.kind === "renewal"))
      .map((e): HistoryEvent => {
        const plain = siteEventText(e);
        return { id: e.id, at: e.at, by: "checks", tone: e.tone, title: plain?.title ?? e.title, text: plain?.text ?? e.lines[0] ?? null, falseAlarm: falseAlarm(e.type, e.payload) };
      }),
  };
}

async function listActions(user: CurrentUser, siteId: string, show: HistoryShow | null, limit: number) {
  const others = Object.values(OTHERS).filter((o) => can(user, o.permission, { siteId })).map((o) => o.target);
  const rows = await db
    .select({ log: activityLog, name: users.name, event: { type: events.type, payload: events.payload } })
    .from(activityLog)
    .leftJoin(users, eq(users.id, activityLog.actorUserId))
    .leftJoin(events, and(eq(activityLog.action, "event.ack"), sql`${events.id}::text = ${activityLog.targetId}`))
    .where(
      and(
        eq(activityLog.workspaceId, user.workspace.id),
        or(
          and(eq(activityLog.targetType, "site"), eq(activityLog.targetId, siteId)),
          and(eq(activityLog.targetType, "renewal"), inArray(activityLog.targetId, db.select({ id: sql<string>`${renewals.id}::text` }).from(renewals).where(eq(renewals.siteId, siteId)))),
          and(or(eq(activityLog.action, "event.ack"), others.length ? inArray(activityLog.targetType, others) : undefined), sql`${activityLog.data}->>'siteId' = ${siteId}`),
        ),
        // Asking for a check changes nothing.
        not(eq(activityLog.action, "job.run")),
        show === "renewals" ? aboutRenewals : show === "team" ? and(not(aboutRenewals), notInArray(activityLog.targetType, Object.values(OTHERS).map((o) => o.target))) : isOther(show) ? eq(activityLog.targetType, OTHERS[show].target) : undefined,
      ),
    )
    .orderBy(desc(activityLog.createdAt))
    .limit(limit);
  return {
    end: rows.length === limit ? rows.at(-1)!.log.createdAt : null,
    entries: rows.map(({ log, name, event }): HistoryAction => ({
      id: log.id, at: log.createdAt, by: "person", person: name || log.actorLabel, action: log.action, target: log.targetName, data: log.data,
      problem: event ? (siteEventText(event)?.title ?? null) : null,
    })),
  };
}

/** Everything that happened to a site, the newest first: problems, what the team did and renewals. */
export async function getSiteHistory(user: CurrentUser, site: { id: string; domain: string }, o: { show?: HistoryShow | null; limit: number }) {
  authorize(user, "monitoring.read", { siteId: site.id });
  const show = o.show ?? null;
  // Who did what is internal, like the team and the notes.
  const seesTeam = can(user, "core.sites.internal", { siteId: site.id });
  // One more than fits, to know if there is more.
  const [checks, people] = await Promise.all([
    show === "team" || isOther(show) ? null : listEvents(user, site, show, o.limit + 1, seesTeam),
    show === "problems" || !seesTeam ? null : listActions(user, site.id, show, o.limit + 1),
  ]);
  return { ...mergeHistory<HistoryEntry>([checks, people].filter((l) => l !== null), o.limit), shows: HISTORY_SHOWS.filter((s) => (s !== "team" && !isOther(s)) || (seesTeam && (!isOther(s) || can(user, OTHERS[s].permission, { siteId: site.id })))) };
}
