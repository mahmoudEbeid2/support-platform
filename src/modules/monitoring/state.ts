import { and, eq, inArray, isNotNull, isNull, ne, notLike } from "drizzle-orm";
import { db, type Tx } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { isSilent } from "@/core/events/silent";
import { closeEvents, emitEvent } from "@/core/events/service";
import { pagesPayload, type PageFinding } from "@/core/pages/findings";
import { LIVE_ONLY } from "@/core/notifications/categories";
import { lifecycleOf } from "@/core/sites/constants";
import { sites } from "@/core/sites/schema";
import { kindDefs } from "@/registry";
import { checkKind } from "./check-kinds";
import type { Results } from "./checks";
import { BLOCKED, CHECKS, CHECK_KEYS, type CheckKey } from "./checks/meta";
import type { CheckResult, Site } from "./checks/types";
import { monitoringDefaults } from "./config";
import { checkResults, checkState, incidents, siteState } from "./schema";
import { alertType, eventSeverity, severityOf, worst } from "./severity";

const DAY = 86_400_000;
const pagesOf = (r: CheckResult | undefined): PageFinding[] => (r?.finding?.url ? [{ ...r.finding, url: r.finding.url }] : []);
const findingsOf = (r: CheckResult) => (r.finding ? { total: 1, pages: pagesOf(r) } : null);
const PROBLEM_TYPES = (["critical", "warning"] as const).map(alertType);
/** The first one that failed is the cause in the alert. */
const DOWN_CHECKS: CheckKey[] = ["dns", "wp_error", "http"];

export interface Outcome {
  results: Results;
  /** Checks that are turned on for the site. */
  active: ReadonlySet<CheckKey>;
  attempts: number;
  /** When the first attempt of this run failed. */
  failedAt?: Date;
  now: Date;
  blockedAlertMinutes?: number;
}

type Incident = typeof incidents.$inferSelect;

/** Open incidents someone has acknowledged, by any of the events that reported them. */
async function acknowledged(tx: Tx, siteId: string, downSince: Date | null) {
  const acked = await tx
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.siteId, siteId),
        eq(events.module, "monitoring"),
        isNotNull(events.ackedBy),
      ),
    );
  const outage = downSince?.toISOString();
  return (i: Incident) =>
    acked.some(({ type, payload }) => {
      // One outage is one problem, even when its cause changes.
      if (outage && (CHECKS as Record<string, { down: boolean }>)[i.kind]?.down) {
        return type === "monitoring.site_down" ? payload.since === outage : payload.downSince === outage;
      }
      const listed = type === "monitoring.reminder" ? (payload.incidents as { check: string; since: string }[]) : [payload];
      return listed.some((p) => p.check === i.kind && p.since === i.startedAt.toISOString());
    });
}

/**
 * Saves one run of one site: history, state, incidents and events, all in one
 * transaction. Events are sent on changes only.
 */
export async function applyOutcome(site: Site, { results, active, attempts, failedAt, now, blockedAlertMinutes = monitoringDefaults.blockedAlertMinutes }: Outcome) {
  const { workspaceId, id: siteId } = site;
  await db.transaction(async (tx) => {
    // Archived while the run was going on.
    const [found] = await tx
      .select({ stage: sites.stage, status: sites.status, archivedAt: sites.archivedAt })
      .from(sites)
      .where(and(eq(sites.id, siteId), isNull(sites.archivedAt)));
    if (!found) return;
    const live = lifecycleOf(found) === "live";

    await tx.insert(siteState).values({ siteId, workspaceId }).onConflictDoNothing();
    const [before] = await tx.select().from(siteState).where(eq(siteState.siteId, siteId)).for("update");
    const states = new Map((await tx.select().from(checkState).where(eq(checkState.siteId, siteId))).map((s) => [s.check, s]));
    const event = { workspaceId, siteId, module: "monitoring" };
    const since = failedAt ?? now;

    const history = CHECK_KEYS.flatMap((check) => {
      const r = results[check];
      return r ? [{ workspaceId, siteId, check, ok: r.ok, httpStatus: r.httpStatus, ms: r.ms, error: r.error, at: now }] : [];
    });
    if (isSilent()) {
      const { http } = results;
      const bad = Object.values(results).some((r) => r.status !== "ok");
      const troubled = !!before!.downSince || !!before!.blockedSince || [...states.values()].some((s) => s.status === "failing");
      if (bad || troubled) {
        // The page shows it at once. The next normal run opens the problem and tells people, as it would for any other.
        if (history.length) await tx.insert(checkResults).values(history);
        if (troubled) return;
        const cause = DOWN_CHECKS.map((c) => results[c]).find((r) => r?.status === "fail");
        const status = http?.status === "blocked" ? "blocked" : cause ? "down" : DOWN_CHECKS.some((c) => results[c]?.ok) ? "up" : "unknown";
        await tx.update(siteState).set({ status, lastHttpStatus: http?.httpStatus ?? null, lastMs: http?.ms ?? null, lastError: (cause ?? (status === "blocked" ? http : undefined))?.details ?? null, lastCheckedAt: now }).where(eq(siteState.siteId, siteId));
        return;
      }
    }

    const openIncident = async (check: CheckKey, result: CheckResult) => {
      const [row] = await tx
        .insert(incidents)
        .values({ workspaceId, siteId, kind: check, cause: result.details, findings: findingsOf(result), startedAt: since })
        .onConflictDoNothing()
        .returning();
      return row;
    };
    const closeIncident = async (check: CheckKey) => {
      const [row] = await tx
        .update(incidents)
        .set({ resolvedAt: now })
        .where(and(eq(incidents.siteId, siteId), eq(incidents.kind, check), isNull(incidents.resolvedAt)))
        .returning();
      await closeEvents(tx, { ...event, types: PROBLEM_TYPES, payload: { check } });
      return row;
    };

    const failing = new Set<CheckKey>();
    let recovered = false;
    for (const check of CHECK_KEYS) {
      const old = states.get(check);
      const wasFailing = old?.status === "failing";
      if (!active.has(check)) {
        // Turned off while failing: close it without an alert.
        if (wasFailing) {
          await closeIncident(check);
          await tx
            .update(checkState)
            .set({ status: "unknown", since: now, consecutiveFailures: 0 })
            .where(and(eq(checkState.siteId, siteId), eq(checkState.check, check)));
        }
        continue;
      }
      const result = results[check];
      if (!result) {
        // Not reached in this run, so what we knew still stands.
        if (wasFailing) failing.add(check);
        continue;
      }

      const failures = result.status === "ok" ? 0 : (old?.consecutiveFailures ?? 0) + (result.status === "fail" ? 1 : 0);
      let status: "ok" | "failing" | "unknown";
      if (result.status === "ok") status = "ok";
      else if (wasFailing || (result.status === "fail" && failures >= CHECKS[check].failAfter)) status = "failing";
      else status = result.status === "blocked" ? "unknown" : (old?.status ?? "unknown");

      const state = {
        status,
        since: old && old.status === status ? old.since : status === "failing" ? since : now,
        consecutiveFailures: failures,
        lastResult: { ...result },
        lastCheckedAt: now,
      };
      await tx
        .insert(checkState)
        .values({ siteId, check, workspaceId, ...state })
        .onConflictDoUpdate({ target: [checkState.siteId, checkState.check], set: state });

      if (status === "failing") {
        failing.add(check);
        if (!wasFailing) {
          const incident = await openIncident(check, result);
          if (incident && !CHECKS[check].down) {
            await emitEvent(tx, {
              ...event,
              type: alertType(severityOf(check)),
              dedupeKey: `monitoring.check_failing:${incident.id}`,
              payload: { check, cause: result.details, incident: incident.id, ...pagesPayload(pagesOf(result)), since: incident.startedAt.toISOString() },
            });
          }
        } else if (result.status === "fail") {
          await tx
            .update(incidents)
            .set({ cause: result.details, findings: findingsOf(result) })
            .where(and(eq(incidents.siteId, siteId), eq(incidents.kind, check), isNull(incidents.resolvedAt)));
        }
      } else if (wasFailing) {
        if (CHECKS[check].down) recovered = true;
        const incident = await closeIncident(check);
        if (incident && !CHECKS[check].down) {
          await emitEvent(tx, {
            ...event,
            type: "monitoring.check_recovered",
            dedupeKey: `monitoring.check_recovered:${incident.id}`,
            payload: { check, since: incident.startedAt.toISOString(), until: now.toISOString() },
          });
        }
      }
    }

    if (history.length) await tx.insert(checkResults).values(history);

    /* ---------- The site as a whole ---------- */

    const { http } = results;
    const isBlocked = http?.status === "blocked";
    const cause = DOWN_CHECKS.find((c) => failing.has(c) && results[c]?.status === "fail") ?? DOWN_CHECKS.find((c) => failing.has(c));
    const status = isBlocked ? "blocked" : cause ? "down" : DOWN_CHECKS.some((c) => results[c]?.ok) ? "up" : "unknown";
    // While a down site only blocks us, we can't say that it is back: the outage stays open.
    let downSince = before!.downSince;
    let isBack = false;
    if (status === "down" && !downSince) {
      downSince = since;
      const pages = pagesOf(results[cause!]);
      const [incident] = pages.length ? await tx.select({ id: incidents.id }).from(incidents).where(and(eq(incidents.siteId, siteId), eq(incidents.kind, cause!), isNull(incidents.resolvedAt))) : [];
      await emitEvent(tx, {
        ...event,
        type: "monitoring.site_down",
        dedupeKey: `monitoring.site_down:${siteId}:${now.toISOString()}`,
        payload: { check: cause, cause: results[cause!]?.details ?? "", ...(incident && { incident: incident.id, ...pagesPayload(pages) }), attempts, since: since.toISOString() },
      });
    } else if (downSince && (status === "up" || status === "unknown")) {
      await closeEvents(tx, { ...event, types: ["monitoring.site_down"] });
      // Nothing recovered when the failing check was only turned off.
      if (status === "up" && recovered) {
        isBack = true;
        await emitEvent(tx, {
          ...event,
          type: "monitoring.site_up",
          dedupeKey: `monitoring.site_up:${siteId}:${now.toISOString()}`,
          payload: { since: downSince.toISOString(), until: now.toISOString() },
        });
      }
      downSince = null;
    }

    let blockedSince = before!.blockedSince;
    if (isBlocked) {
      blockedSince ??= now;
      if (now.getTime() - blockedSince.getTime() >= blockedAlertMinutes * 60_000) {
        const [incident] = await tx
          .insert(incidents)
          .values({ workspaceId, siteId, kind: BLOCKED, cause: http.details, startedAt: blockedSince })
          .onConflictDoNothing()
          .returning();
        if (incident) {
          await emitEvent(tx, {
            ...event,
            type: "monitoring.site_blocked",
            dedupeKey: `monitoring.site_blocked:${incident.id}`,
            payload: { check: BLOCKED, cause: http.details, since: blockedSince.toISOString() },
          });
        }
      }
    } else if (blockedSince) {
      const [incident] = await tx
        .update(incidents)
        .set({ resolvedAt: now })
        .where(and(eq(incidents.siteId, siteId), eq(incidents.kind, BLOCKED), isNull(incidents.resolvedAt)))
        .returning();
      await closeEvents(tx, { ...event, types: ["monitoring.site_blocked"] });
      // Quiet when it is down now, or when "back after X" was just sent.
      if (incident && status === "up" && http?.ok && !isBack) {
        await emitEvent(tx, {
          ...event,
          type: "monitoring.site_unblocked",
          dedupeKey: `monitoring.site_unblocked:${incident.id}`,
          payload: { since: blockedSince.toISOString(), until: now.toISOString() },
        });
      }
      blockedSince = null;
    }
    const problem = (cause && results[cause]) || (isBlocked ? http : undefined);
    await tx
      .update(siteState)
      .set({
        status,
        downSince,
        blockedSince,
        consecutiveFailures: status === "down" ? before!.consecutiveFailures + 1 : isBlocked ? before!.consecutiveFailures : 0,
        lastHttpStatus: http?.httpStatus ?? null,
        lastMs: http?.ms ?? null,
        lastError: problem?.details ?? null,
        lastCheckedAt: now,
      })
      .where(eq(siteState.siteId, siteId));

    if (isSilent()) return;

    /* ---------- Daily reminder: one per site, with every open incident nobody acknowledged ---------- */

    // A blocked site gets one alert, and expiry dates have their own schedule.
    const all = await tx
      .select()
      .from(incidents)
      .where(and(eq(incidents.siteId, siteId), isNull(incidents.resolvedAt), ne(incidents.kind, BLOCKED), notLike(incidents.kind, "expiry%")))
      .orderBy(incidents.startedAt);
    // A site that isn't live only alerts about its domain and certificate.
    const open = live ? all : all.filter((i) => !LIVE_ONLY.includes(kindDefs.get(checkKind(i.kind))!.category));
    if (!open.length) {
      await closeEvents(tx, { ...event, types: ["monitoring.reminder"] });
      return;
    }
    const isDue = (i: Incident) => now.getTime() - (i.lastRemindedAt ?? i.startedAt).getTime() >= DAY;
    if (!open.some(isDue)) return;
    const isAcked = await acknowledged(tx, siteId, downSince);
    const waiting = open.filter((i) => !isAcked(i));
    if (waiting.some(isDue)) {
      // As its alert said it: missing pages are a warning or critical.
      const alerts = await tx
        .select({ type: events.type, payload: events.payload })
        .from(events)
        .where(and(eq(events.siteId, siteId), eq(events.module, "monitoring"), inArray(events.type, PROBLEM_TYPES), isNull(events.resolvedAt)));
      const severity = (kind: string) => worst([severityOf(kind), ...alerts.filter((a) => a.payload.check === kind).map((a) => eventSeverity(a))]);
      // The new reminder replaces yesterday's in the open events list.
      await closeEvents(tx, { ...event, types: ["monitoring.reminder"] });
      await emitEvent(tx, {
        ...event,
        type: "monitoring.reminder",
        dedupeKey: `monitoring.reminder:${siteId}:${now.toISOString()}`,
        payload: {
          status: live ? status : "unknown",
          downSince: (live && downSince?.toISOString()) || null,
          ...pagesPayload(waiting.flatMap((i) => i.findings?.pages ?? []), waiting.reduce((n, i) => n + (i.findings?.total ?? 0), 0)),
          incidents: waiting.map((i) => ({ check: i.kind, cause: i.cause, since: i.startedAt.toISOString(), severity: severity(i.kind) })),
        },
      });
      await tx.update(incidents).set({ lastRemindedAt: now }).where(inArray(incidents.id, waiting.map((i) => i.id)));
    }
  });
}
