import { hostname } from "node:os";
import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, max } from "drizzle-orm";
import { db, pool } from "@/core/db/client";
import { emitEvent } from "@/core/events/service";
import { createBoss, queueOptions, singletonKey, type JobPayload } from "@/core/jobs/boss";
import { closeInterruptedRuns, runJob } from "@/core/jobs/runner";
import { workerHeartbeats } from "@/core/jobs/schema";
import { dispatchNotifications, escalateDue } from "@/core/notifications/service";
import { pollTelegram } from "@/core/telegram/service";
import { groupOldReady } from "@/core/inbox/group";
import { runDeletions, stopJobsWith } from "@/core/sites/deletion/run";
import { shortenNames } from "@/core/sites/names";
import { requeueOnboarding } from "@/core/sites/onboarding/service";
import { coreWorker } from "@/core/worker";
import { workspaceModules, workspaces } from "@/core/workspaces/schema";
import { chatWorker } from "@/modules/chat/worker";
import { linksWorker } from "@/modules/links/worker";
import { probeAddresses } from "@/modules/monitoring/uptime";
import { monitoringWorker } from "@/modules/monitoring/worker";
import { ticketsWorker } from "@/modules/tickets/worker";
import { vaultWorker } from "@/modules/vault/worker";
import { worklogWorker } from "@/modules/worklog/worker";
import { jobDefs } from "@/registry";

const startedAt = new Date();
const stopping = new AbortController();
const modules = [monitoringWorker, ticketsWorker, worklogWorker, vaultWorker, chatWorker, linksWorker(probeAddresses)];
const workers = [coreWorker(startedAt, modules), ...modules];
const handlers = Object.assign({}, ...workers.map((w) => w.handlers)) as (typeof monitoringWorker)["handlers"];
const boss = createBoss("worker");

/** Repeats until shutdown. One failure never ends the loop. */
async function loop(name: string, seconds: number, fn: () => Promise<unknown>) {
  while (!stopping.signal.aborted) {
    await fn().catch((err: Error) => console.error(`[${name}]`, err.message));
    await sleep(seconds * 1000, undefined, { signal: stopping.signal }).catch(() => undefined);
  }
}

/** A deploy takes less than this. */
const OFF_MINUTES = 10;

/** After a real gap: nobody could say so while it lasted. */
async function reportGap(now: Date) {
  const [last] = await db.select({ at: max(workerHeartbeats.lastSeenAt) }).from(workerHeartbeats);
  if (!last?.at || now.getTime() - last.at.getTime() < OFF_MINUTES * 60_000) return;
  const from = last.at.toISOString();
  for (const { id } of await db.select({ id: workspaces.id }).from(workspaces)) {
    await emitEvent(db, { workspaceId: id, module: "core", type: "worker.was_off", dedupeKey: `worker.was_off:${from}`, payload: { from, until: now.toISOString() } });
  }
}

async function heartbeat() {
  const now = new Date();
  await reportGap(now).catch((err: Error) => console.error("[heartbeat]", err.message));
  await db
    .insert(workerHeartbeats)
    .values({ workerId: "main", lastSeenAt: now, startedAt })
    .onConflictDoUpdate({ target: workerHeartbeats.workerId, set: { lastSeenAt: now, startedAt } });
  // After the DB write on purpose: a dead database must trigger the external alert too.
  const url = process.env.HEALTHCHECK_PING_URL;
  if (url) {
    const res = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
    if (!res?.ok) console.error("[heartbeat] external ping failed");
  }
}

/** Schedules every job for every workspace, including ones created later. */
async function syncSchedules() {
  const all = await db.select({ id: workspaces.id, timezone: workspaces.timezone }).from(workspaces);
  for (const { id: workspaceId, timezone } of all) {
    for (const def of jobDefs.values()) {
      if (!def.cron) continue;
      const data: JobPayload = { workspaceId, triggeredBy: "schedule" };
      await boss.schedule(def.key, def.cron, data, { key: workspaceId, tz: timezone, singletonKey: singletonKey(data) });
    }
  }
}

/** One workspace that fails doesn't stop the others. */
async function forWorkspaces(module: string, run: (workspaceId: string) => Promise<unknown>) {
  const on = await db.select({ id: workspaceModules.workspaceId }).from(workspaceModules).where(and(eq(workspaceModules.module, module), eq(workspaceModules.enabled, true)));
  for (const { id } of on) await run(id).catch((err: Error) => console.error(`[${module}]`, err.message));
}

async function main() {
  await boss.start();
  const interrupted = await closeInterruptedRuns();
  if (interrupted) console.log(`[worker] closed ${interrupted} interrupted run(s)`);
  for (const def of jobDefs.values()) {
    const handler = handlers[def.key];
    if (!handler) throw new Error(`No handler for job ${def.key}`);
    const { policy, ...options } = queueOptions(def);
    await boss.createQueue(def.key, { policy, ...options });
    await boss.updateQueue(def.key, options);
    await boss.work<JobPayload>(def.key, { pollingIntervalSeconds: 2, localConcurrency: def.concurrency ?? 1 }, async ([job]) => {
      if (job) await runJob(def.key, handler, job.data, AbortSignal.any([job.signal, stopping.signal]));
    });
  }
  // Drop schedules of jobs that no longer exist in code.
  for (const s of await boss.getSchedules()) {
    if (!jobDefs.get(s.name)?.cron) await boss.unschedule(s.name, s.key);
  }
  console.log(`[worker] started on ${hostname()} with ${jobDefs.size} job(s)`);
  // Once for what older releases left. Nothing waits for it.
  void groupOldReady().catch((err: Error) => console.error("[inbox]", err.message));
  void shortenNames().then((n) => n && console.log(`[names] ${n} site(s) got a short name`)).catch((err: Error) => console.error("[names]", err.message));
  await Promise.all([
    loop("heartbeat", 60, heartbeat),
    loop("schedules", 300, syncSchedules),
    loop("onboarding", 20, () => requeueOnboarding((...a) => boss.send(...a))),
    loop("site-deletion", 5, () => runDeletions(stopJobsWith(boss))),
    loop("notifications", 5, () => dispatchNotifications()),
    loop("escalations", 30, () => escalateDue()),
    loop("telegram", 4, () => pollTelegram()),
    ...workers.flatMap((w) => (w.loops ?? []).map((l) => loop(l.name, l.seconds, () => forWorkspaces(w.key, l.run)))),
  ]);
}

async function shutdown(signal: string) {
  if (stopping.signal.aborted) return;
  console.log(`[worker] ${signal}, stopping`);
  stopping.abort();
  await boss.stop({ graceful: true, timeout: 8_000 }).catch(() => undefined);
  await pool.end().catch(() => undefined);
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

main().catch((err) => {
  // Docker restarts the container.
  console.error("[worker] fatal:", err);
  process.exit(1);
});
