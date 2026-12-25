import { and, eq, isNull } from "drizzle-orm";
import type { Executor, Tx } from "@/core/db/client";
import { closeEvents, emitEvent } from "@/core/events/service";
import { isSilent } from "@/core/events/silent";
import { MAX_FINDINGS, pagesPayload, type PageFinding } from "@/core/pages/findings";
import { baselines, incidents, snapshots } from "./schema";
import { alertType, severityOf } from "./severity";

export type BaselineKind = typeof baselines.$inferSelect["kind"];
export type SnapshotKind = typeof snapshots.$inferSelect["kind"];
type SiteRef = { id: string; workspaceId: string };

export interface Problem {
  cause: string;
  /** More than usual of the same: `<kind>_many` in the severity map. */
  many?: boolean;
  /** More lines for the alert. */
  lines?: string[];
  /** The pages it is about, the new ones first. */
  pages?: PageFinding[];
  /** When there are more than those in `pages`. */
  pagesTotal?: number;
  /** Can be accepted with "Intentional change". */
  accept?: BaselineKind;
  /** Alert although this incident is open already, because something new was found. */
  news?: boolean;
}

/**
 * Brings one kind of problem of a site up to date: opens or resolves its
 * incident and alerts on changes only. `null` means it is fine.
 */
export async function syncProblem(tx: Tx, site: SiteRef, kind: string, problem: Problem | null, now: Date, o: { silent?: boolean } = {}) {
  // A first look leaves it to the next normal run, which opens it and tells people.
  if (isSilent()) return;
  const base = { workspaceId: site.workspaceId, siteId: site.id, module: "monitoring" };
  const isOpen = and(eq(incidents.siteId, site.id), eq(incidents.kind, kind), isNull(incidents.resolvedAt));
  if (!problem) {
    const [closed] = await tx.update(incidents).set({ resolvedAt: now }).where(isOpen).returning();
    if (!closed) return;
    await closeEvents(tx, { ...base, types: ["monitoring.check_failing", "monitoring.check_critical"], payload: { check: kind } });
    if (o.silent) return;
    await emitEvent(tx, {
      ...base,
      type: "monitoring.check_recovered",
      dedupeKey: `monitoring.check_recovered:${closed.id}`,
      payload: { check: kind, since: closed.startedAt.toISOString(), until: now.toISOString() },
    });
    return;
  }
  const { cause, pages = [], pagesTotal = pages.length } = problem;
  const findings = pages.length ? { total: pagesTotal, pages: pages.slice(0, MAX_FINDINGS) } : null;
  const [opened] = await tx
    .insert(incidents)
    .values({ workspaceId: site.workspaceId, siteId: site.id, kind, cause, findings, startedAt: now })
    .onConflictDoNothing()
    .returning();
  const [incident] = opened ? [opened] : await tx.update(incidents).set({ cause, findings }).where(isOpen).returning();
  if (!opened && !problem.news) return;
  await emitEvent(tx, {
    ...base,
    type: alertType(severityOf(problem.many ? `${kind}_many` : kind)),
    dedupeKey: `monitoring.problem:${incident!.id}${opened ? "" : `:${now.toISOString()}`}`,
    payload: { check: kind, cause, incident: incident!.id, ...pagesPayload(pages, pagesTotal), lines: problem.lines, accept: problem.accept, since: incident!.startedAt.toISOString() },
  });
}

/* ---------- Baselines: what is normal for a site ---------- */

type Json = Record<string, unknown>;
const key = (siteId: string, kind: BaselineKind) => and(eq(baselines.siteId, siteId), eq(baselines.kind, kind));

export async function readBaseline<T extends object>(ex: Executor, siteId: string, kind: BaselineKind) {
  const [row] = await ex.select({ data: baselines.data, setAt: baselines.setAt }).from(baselines).where(key(siteId, kind));
  return row ? { data: row.data as T, setAt: row.setAt } : null;
}

/** By the system: the first one, or a growth of it, which keeps the date and author. `restart` when the old one is void. */
export async function saveBaseline(tx: Tx, site: SiteRef, kind: BaselineKind, data: object, now: Date, o: { restart?: boolean } = {}) {
  await tx
    .insert(baselines)
    .values({ workspaceId: site.workspaceId, siteId: site.id, kind, data: data as Json, setAt: now })
    .onConflictDoUpdate({ target: [baselines.siteId, baselines.kind], set: { data: data as Json, ...(o.restart && { setAt: now, setBy: null }) } });
}

/** Someone accepted a change, or another run finished, while this one was still looking. */
export async function isStale(tx: Tx, siteId: string, kind: "sitemap" | "woo", base: { setAt: Date } | null, last: { takenAt: Date } | null) {
  const [[b], [s]] = [
    await tx.select({ at: baselines.setAt }).from(baselines).where(key(siteId, kind)),
    await tx.select({ at: snapshots.takenAt }).from(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, kind))),
  ];
  return b?.at.getTime() !== base?.setAt.getTime() || s?.at.getTime() !== last?.takenAt.getTime();
}

export async function readSnapshot<D extends object, S extends object>(ex: Executor, siteId: string, kind: SnapshotKind) {
  const [row] = await ex.select().from(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, kind)));
  return row ? { data: row.data as D, summary: row.summary as S, takenAt: row.takenAt } : null;
}

/** Leave `data` out when it didn't change: it can be large. */
export async function saveSnapshot(tx: Tx, site: SiteRef, kind: SnapshotKind, now: Date, v: { data?: object; summary?: object }) {
  const set = {
    takenAt: now,
    ...(v.data && { data: v.data as Json }),
    ...(v.summary && { summary: v.summary as Json }),
  };
  await tx
    .insert(snapshots)
    .values({ siteId: site.id, workspaceId: site.workspaceId, kind, data: {}, ...set })
    .onConflictDoUpdate({ target: [snapshots.siteId, snapshots.kind], set });
}
