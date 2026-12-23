import { and, eq, isNull } from "drizzle-orm";
import type { Tx } from "@/core/db/client";
import { closeEvents, emitEvent } from "@/core/events/service";
import { baselines, incidents, snapshots } from "./schema";

export type BaselineKind = typeof baselines.$inferSelect["kind"];
export type SnapshotKind = typeof snapshots.$inferSelect["kind"];
type SiteRef = { id: string; workspaceId: string };

export interface Problem {
  cause: string;
  severity: "warning" | "critical";
  /** More lines for the alert. */
  lines?: string[];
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
  const [opened] = await tx
    .insert(incidents)
    .values({ workspaceId: site.workspaceId, siteId: site.id, kind, cause: problem.cause, startedAt: now })
    .onConflictDoNothing()
    .returning();
  const [incident] = opened ? [opened] : await tx.update(incidents).set({ cause: problem.cause }).where(isOpen).returning();
  if (!opened && !problem.news) return;
  await emitEvent(tx, {
    ...base,
    type: problem.severity === "critical" ? "monitoring.check_critical" : "monitoring.check_failing",
    dedupeKey: `monitoring.problem:${incident!.id}${opened ? "" : `:${now.toISOString()}`}`,
    payload: { check: kind, cause: problem.cause, lines: problem.lines, accept: problem.accept, since: incident!.startedAt.toISOString() },
  });
}

/* ---------- Baselines: what is normal for a site ---------- */

type Json = Record<string, unknown>;
const key = (siteId: string, kind: BaselineKind) => and(eq(baselines.siteId, siteId), eq(baselines.kind, kind));

export async function readBaseline<T extends object>(tx: Tx, siteId: string, kind: BaselineKind): Promise<T | null> {
  const [row] = await tx.select({ data: baselines.data }).from(baselines).where(key(siteId, kind));
  return (row?.data as T | undefined) ?? null;
}

/** By the system: the first one, or a growth of it. Keeps the date and author of an existing one. */
export async function saveBaseline(tx: Tx, site: SiteRef, kind: BaselineKind, data: object, now: Date) {
  await tx
    .insert(baselines)
    .values({ workspaceId: site.workspaceId, siteId: site.id, kind, data: data as Json, setAt: now })
    .onConflictDoUpdate({ target: [baselines.siteId, baselines.kind], set: { data: data as Json } });
}

export async function readSnapshot<D extends object, S extends object>(tx: Tx, siteId: string, kind: SnapshotKind) {
  const [row] = await tx.select().from(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, kind)));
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
