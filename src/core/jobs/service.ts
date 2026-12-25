import { and, desc, eq, gt, inArray, max, sql } from "drizzle-orm";
import { logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { events } from "@/core/events/schema";
import { authorize, authorizeEverywhere, can, type CurrentUser } from "@/core/permissions/can";
import { users } from "@/core/users/schema";
import { getSite } from "@/core/sites/service";
import { jobDefs } from "@/registry";
import { singletonKey, webBoss, type JobPayload } from "./boss";
import { nextRun } from "./cron";
import { jobRuns, jobSettings, workerHeartbeats } from "./schema";

const findJob = (user: CurrentUser, key: string) => {
  const def = jobDefs.get(key);
  if (!def || !user.enabledModules.has(def.module)) throw new UserError("Unknown job.");
  return def;
};

export async function listJobs(user: CurrentUser) {
  authorize(user, "core.jobs.read");
  const defs = [...jobDefs.values()].filter((d) => user.enabledModules.has(d.module));
  const [last, settings] = await Promise.all([
    db
      .selectDistinctOn([jobRuns.job])
      .from(jobRuns)
      .where(eq(jobRuns.workspaceId, user.workspace.id))
      .orderBy(jobRuns.job, desc(jobRuns.startedAt)),
    db.select().from(jobSettings).where(eq(jobSettings.workspaceId, user.workspace.id)),
  ]);
  return defs.map((def) => ({
    ...def,
    paused: settings.find((s) => s.job === def.key)?.paused ?? false,
    lastRun: last.find((r) => r.job === def.key) ?? null,
  }));
}

export async function getJobHistory(user: CurrentUser, key: string) {
  const job = (await listJobs(user)).find((j) => j.key === key);
  if (!job) throw new UserError("Unknown job.");
  const runs = await db
    .select({ run: jobRuns, triggeredByEmail: users.email })
    .from(jobRuns)
    .leftJoin(users, sql`${users.id}::text = ${jobRuns.triggeredBy}`)
    .where(and(eq(jobRuns.workspaceId, user.workspace.id), eq(jobRuns.job, key)))
    .orderBy(desc(jobRuns.startedAt))
    .limit(50);
  return { job, runs: runs.map((r) => ({ ...r.run, triggeredBy: r.triggeredByEmail ?? r.run.triggeredBy })) };
}

/** Queues the whole job, or only one site for `perSite` jobs. Works while the job is paused. */
export async function runJobNow(
  user: CurrentUser,
  key: string,
  siteId?: string,
  send: (queue: string, data: JobPayload, options: { singletonKey: string }) => Promise<string | null> = async (...a) =>
    (await webBoss()).send(...a),
) {
  const def = findJob(user, key);
  if (!def.cron) throw new UserError("This job starts by itself.");
  if (siteId) {
    if (!def.perSite) throw new UserError("This job can't run for a single site.");
    authorize(user, "core.jobs.run", { siteId });
    await getSite(user, siteId);
  } else {
    authorizeEverywhere(user, "core.jobs.run");
  }
  const payload: JobPayload = { workspaceId: user.workspace.id, siteId, triggeredBy: user.id };
  let id: string | null;
  try {
    id = await send(key, payload, { singletonKey: singletonKey(payload) });
  } catch (err) {
    console.error("[jobs] enqueue failed:", (err as Error).message);
    throw new UserError("Could not queue the job. Is the worker running?");
  }
  if (!id) throw new UserError("This job is already queued.");
  await logUserAction(db, user, { action: "job.run", target: { type: "job", id: key, name: def.label }, data: siteId ? { siteId } : undefined });
}

export async function setJobPaused(user: CurrentUser, key: string, paused: boolean) {
  authorize(user, "core.jobs.manage");
  const def = findJob(user, key);
  if (!def.cron) throw new UserError("This job has no schedule to pause.");
  await db.transaction(async (tx) => {
    await tx
      .insert(jobSettings)
      .values({ workspaceId: user.workspace.id, job: key, paused, pausedBy: user.id })
      .onConflictDoUpdate({
        target: [jobSettings.workspaceId, jobSettings.job],
        set: { paused, pausedBy: user.id, updatedAt: new Date() },
      });
    await logUserAction(tx, user, { action: paused ? "job.pause" : "job.resume", target: { type: "job", id: key, name: def.label } });
  });
}

async function workerIsRunning() {
  const [beat] = await db.select({ at: max(workerHeartbeats.lastSeenAt) }).from(workerHeartbeats);
  return !!beat?.at && Date.now() - beat.at.getTime() <= 3 * 60_000;
}

export interface LiveStatus {
  running: boolean;
  /** Milliseconds until the next automatic check of the sites. Null: every check is paused. */
  nextIn: number | null;
}

/** For the top bar. A stopped worker is only shown to people who may see the jobs, like the banner. */
export async function getLiveStatus(user: CurrentUser): Promise<LiveStatus | null> {
  const checks = [...jobDefs.values()].filter((d) => d.perSite && user.enabledModules.has(d.module));
  if (!checks.length || !can(user, "core.sites.read")) return null;
  const [running, settings] = await Promise.all([
    workerIsRunning(),
    db.select().from(jobSettings).where(and(eq(jobSettings.workspaceId, user.workspace.id), eq(jobSettings.paused, true))),
  ]);
  if (!running && !can(user, "core.jobs.read")) return null;
  const now = new Date();
  const next = checks
    .filter((d) => !settings.some((s) => s.job === d.key))
    .flatMap((d) => (d.cron ? nextRun(d.cron, user.workspace.timezone, now)?.getTime() : null) ?? []);
  return { running, nextIn: next.length ? Math.min(...next) - now.getTime() : null };
}

/** For the banner: problems with the monitor itself. */
export async function getSystemWarnings(user: CurrentUser) {
  if (!(await workerIsRunning())) {
    return ["The worker is not running, so nothing is being checked."];
  }
  const open = await db
    .select({ type: events.type, payload: events.payload })
    .from(events)
    .where(
      and(
        eq(events.workspaceId, user.workspace.id),
        eq(events.module, "core"),
        inArray(events.type, ["job.stale", "job.recovered"]),
        gt(events.createdAt, new Date(Date.now() - 30 * 86_400_000)),
      ),
    )
    .orderBy(desc(events.createdAt));
  const seen = new Set<unknown>();
  return open.flatMap((e) => {
    if (seen.has(e.payload.job)) return [];
    seen.add(e.payload.job);
    return e.type === "job.stale" ? [`Job "${e.payload.label}" has not finished successfully for a while.`] : [];
  });
}
