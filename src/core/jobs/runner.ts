import { and, desc, eq, inArray, max } from "drizzle-orm";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { emitEvent } from "@/core/events/service";
import type { JobContext, JobDef, JobResult } from "@/core/modules/types";
import { workspaceModules } from "@/core/workspaces/schema";
import { jobDefs } from "@/registry";
import type { JobPayload } from "./boss";
import { jobRuns, jobSettings } from "./schema";

type Handler = (ctx: JobContext) => Promise<JobResult>;

async function isDisabled(def: JobDef & { module: string }, workspaceId: string) {
  const [mod] = await db
    .select({ enabled: workspaceModules.enabled })
    .from(workspaceModules)
    .where(and(eq(workspaceModules.workspaceId, workspaceId), eq(workspaceModules.module, def.module)));
  return !mod?.enabled;
}

async function isPaused(job: string, workspaceId: string) {
  const [row] = await db
    .select({ paused: jobSettings.paused })
    .from(jobSettings)
    .where(and(eq(jobSettings.workspaceId, workspaceId), eq(jobSettings.job, job)));
  return row?.paused ?? false;
}

/** Runs one job for one workspace and records it. Throws on failure so pg-boss retries. */
export async function runJob(key: string, handler: Handler, payload: JobPayload, shutdown?: AbortSignal) {
  const def = jobDefs.get(key);
  if (!def) throw new Error(`Unknown job: ${key}`);
  const { workspaceId, siteId, triggeredBy } = payload;
  if (await isDisabled(def, workspaceId)) return null;
  if (triggeredBy === "schedule" && (await isPaused(key, workspaceId))) return null;

  const [run] = await db.insert(jobRuns).values({ workspaceId, job: key, siteId, triggeredBy }).returning();
  const started = performance.now();
  const finish = (status: "success" | "partial" | "failed", r: JobResult) =>
    db
      .update(jobRuns)
      .set({
        status,
        finishedAt: new Date(),
        durationMs: Math.round(performance.now() - started),
        itemsProcessed: r.processed,
        errors: r.errors.slice(0, 200),
      })
      .where(eq(jobRuns.id, run!.id));

  const timeout = AbortSignal.timeout(def.timeoutSeconds * 1000);
  const signal = shutdown ? AbortSignal.any([shutdown, timeout]) : timeout;
  let abort!: () => void;
  // Also stops handlers that ignore the signal.
  const aborted = new Promise<never>((_, reject) => {
    abort = () => reject(new Error(timeout.aborted ? `Timed out after ${def.timeoutSeconds}s` : "Worker stopped"));
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    const result = await Promise.race([handler({ workspaceId, siteId, signal }), aborted]);
    const status = !result.errors.length ? "success" : result.processed ? "partial" : "failed";
    await finish(status, result);
    return status;
  } catch (err) {
    await finish("failed", { processed: 0, errors: [{ message: (err as Error).message }] });
    throw err;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

/** Runs left open by a crashed worker. Call before the worker takes jobs. */
export async function closeInterruptedRuns() {
  const rows = await db
    .update(jobRuns)
    .set({ status: "failed", finishedAt: new Date(), errors: [{ message: "The worker stopped during this run" }] })
    .where(eq(jobRuns.status, "running"))
    .returning({ id: jobRuns.id });
  return rows.length;
}

/**
 * Raises `job.stale` when a job with `staleAfterMinutes` hasn't succeeded for
 * that long, and `job.recovered` once it does.
 */
export async function checkStaleJobs(
  workspaceId: string,
  workerStartedAt: Date,
  defs: JobDef[] = [...jobDefs.values()],
  now = new Date(),
): Promise<JobResult> {
  const watched = defs.filter((d) => d.staleAfterMinutes);
  for (const def of watched) {
    const owner = jobDefs.get(def.key)?.module;
    if (owner && (await isDisabled({ ...def, module: owner }, workspaceId))) continue;
    if (await isPaused(def.key, workspaceId)) continue;

    const [last] = await db
      .select({ at: max(jobRuns.finishedAt) })
      .from(jobRuns)
      .where(and(eq(jobRuns.workspaceId, workspaceId), eq(jobRuns.job, def.key), inArray(jobRuns.status, ["success", "partial"])));
    const lastSuccess = last?.at ?? null;
    const payload = { job: def.key, label: def.label };
    const base = { workspaceId, module: "core" };

    // After a restart the job gets a full window to run before we complain.
    const reference = Math.max(lastSuccess?.getTime() ?? 0, workerStartedAt.getTime());
    if (now.getTime() - reference > def.staleAfterMinutes! * 60_000) {
      await emitEvent(db, {
        ...base,
        type: "job.stale",
        dedupeKey: `job.stale:${def.key}:${lastSuccess?.toISOString() ?? "never"}`,
        payload: { ...payload, lastSuccessAt: lastSuccess?.toISOString() ?? null, staleAfterMinutes: def.staleAfterMinutes },
      });
      continue;
    }
    if (!lastSuccess) continue;
    const history = await db
      .select({ id: events.id, at: events.createdAt, payload: events.payload })
      .from(events)
      .where(and(eq(events.workspaceId, workspaceId), eq(events.module, "core"), eq(events.type, "job.stale")))
      .orderBy(desc(events.createdAt))
      .limit(100);
    const stale = history.find((e) => e.payload.job === def.key);
    if (stale && lastSuccess > stale.at) {
      await emitEvent(db, { ...base, type: "job.recovered", dedupeKey: `job.recovered:${stale.id}`, payload });
    }
  }
  return { processed: watched.length, errors: [] };
}
