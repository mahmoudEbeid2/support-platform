import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { emitEvent } from "@/core/events/service";
import { checkStaleJobs, closeInterruptedRuns, runJob } from "@/core/jobs/runner";
import { jobRuns } from "@/core/jobs/schema";
import { getJobHistory, listJobs, runJobNow, setJobPaused } from "@/core/jobs/service";
import type { JobDef } from "@/core/modules/types";
import { dispatchNotifications, sendTestAlert, type Senders } from "@/core/notifications/service";
import { updateWorkspaceSettings } from "@/core/settings/service";
import { setupWorkspace } from "./helpers";

const ok = async () => ({ processed: 1, errors: [] });
const silent: Senders = { email: async () => {}, telegram: async () => {}, push: async () => {} };

describe("notifications", () => {
  // The dispatcher works on all workspaces, so start from an empty queue.
  beforeEach(async () => {
    while (await dispatchNotifications(silent));
  });

  it("alerts every channel once, even for a repeated event", async () => {
    const { owner, workspace } = await setupWorkspace();
    await updateWorkspaceSettings(owner.ctx, {
      name: "Test",
      timezone: "Africa/Cairo",
      settings: { telegramChatId: "-100123", alertEmails: ["Ops@example.com", "ops@example.com"] },
    });
    const event = { workspaceId: workspace.id, module: "core", type: "job.recovered", dedupeKey: "same", payload: { label: "Test job" } };
    const results = await Promise.all([1, 2, 3].map(() => emitEvent(db, event)));
    expect(results.filter(Boolean)).toHaveLength(1);
    const sent: string[] = [];
    const senders: Senders = {
      email: async (to, m) => void sent.push(`email ${to} ${m.title}`),
      telegram: async (to, m) => void sent.push(`telegram ${to} ${m.title}`),
      push: async () => {},
    };
    await Promise.all([dispatchNotifications(senders), dispatchNotifications(senders)]);
    expect(sent.sort()).toEqual([`email ${owner.user.email} 🟢 Job "Test job" is running again`, 'email ops@example.com 🟢 Job "Test job" is running again', 'telegram -100123 🟢 Job "Test job" is running again'].sort());
  });

  it("falls back to the Owners, retries failures and records the error", async () => {
    const { owner, workspace } = await setupWorkspace();
    await sendTestAlert(owner.ctx);
    const broken = async () => {
      throw new Error("smtp down");
    };
    await dispatchNotifications({ ...silent, email: broken });
    const where = eq(notifications.workspaceId, workspace.id);
    const [failed] = await db.select().from(notifications).where(where);
    expect(failed).toMatchObject({ status: "pending", attempts: 1, error: "smtp down", recipient: owner.user.email });
    expect(await dispatchNotifications(silent)).toBe(0); // Backing off.
    await db.update(notifications).set({ nextAttemptAt: new Date(0) }).where(where);
    await dispatchNotifications(silent);
    const [sent] = await db.select().from(notifications).where(where);
    expect(sent).toMatchObject({ status: "sent", attempts: 2, error: null });
  });

  it("rolls back the event together with the change that caused it", async () => {
    const { workspace } = await setupWorkspace();
    const change = db.transaction(async (tx) => {
      await emitEvent(tx, { workspaceId: workspace.id, module: "core", type: "alert.test", dedupeKey: "x" });
      throw new Error("rollback");
    });
    await expect(change).rejects.toThrow("rollback");
    expect(await db.select().from(events).where(eq(events.workspaceId, workspace.id)).orderBy(events.createdAt)).toEqual([]);
  });
});

describe("jobs", () => {
  it("records success, partial and failed runs", async () => {
    const { owner, workspace } = await setupWorkspace();
    const payload = { workspaceId: workspace.id, triggeredBy: "schedule" };
    expect(await runJob("core.cleanup", ok, payload)).toBe("success");
    expect(await runJob("core.cleanup", async () => ({ processed: 2, errors: [{ message: "one site" }] }), payload)).toBe("partial");
    const boom = async () => {
      throw new Error("boom");
    };
    await expect(runJob("core.cleanup", boom, { ...payload, triggeredBy: owner.user.id })).rejects.toThrow("boom");
    const { runs } = await getJobHistory(owner.ctx, "core.cleanup");
    expect(runs.map((r) => r.status)).toEqual(["failed", "partial", "success"]);
    expect(runs[0]).toMatchObject({ triggeredBy: owner.user.email, errors: [{ message: "boom" }] });
  });

  it("stops a handler that ignores the abort signal", async () => {
    const { workspace } = await setupWorkspace();
    const stop = new AbortController();
    const payload = { workspaceId: workspace.id, triggeredBy: "schedule" };
    const run = runJob("core.cleanup", () => new Promise(() => {}), payload, stop.signal);
    setTimeout(() => stop.abort(), 200);
    await expect(run).rejects.toThrow("Worker stopped");
  });

  it("skips paused jobs on schedule, not on Run now", async () => {
    const { owner, workspace } = await setupWorkspace();
    await setJobPaused(owner.ctx, "core.cleanup", true);
    expect((await listJobs(owner.ctx)).find((j) => j.key === "core.cleanup")?.paused).toBe(true);
    expect(await runJob("core.cleanup", ok, { workspaceId: workspace.id, triggeredBy: "schedule" })).toBeNull();
    expect(await runJob("core.cleanup", ok, { workspaceId: workspace.id, triggeredBy: owner.user.id })).toBe("success");
  });

  it("checks permissions and duplicates before queueing", async () => {
    const ws = await setupWorkspace();
    const queued: unknown[] = [];
    const send = async (...args: unknown[]) => {
      queued.push(args);
      return "id";
    };
    await runJobNow(ws.owner.ctx, "core.cleanup", undefined, send);
    expect(queued).toMatchObject([["core.cleanup", { triggeredBy: ws.owner.user.id }, { singletonKey: ws.workspace.id }]]);
    await expect(runJobNow(ws.owner.ctx, "core.cleanup", undefined, async () => null)).rejects.toThrow("already queued");
    await expect(runJobNow((await ws.add("designer")).ctx, "core.cleanup", undefined, send)).rejects.toThrow("permission");
    await runJobNow((await ws.add("developer")).ctx, "core.cleanup", undefined, send);
    expect(queued).toHaveLength(2);
  });

  it("closes runs a crashed worker left open", async () => {
    const { workspace } = await setupWorkspace();
    await db.insert(jobRuns).values({ workspaceId: workspace.id, job: "core.cleanup" });
    await closeInterruptedRuns();
    const [run] = await db.select().from(jobRuns).where(eq(jobRuns.workspaceId, workspace.id));
    expect(run?.status).toBe("failed");
  });
});

describe("watchdog", () => {
  it("alerts once when a job goes stale and once when it recovers", async () => {
    const { workspace } = await setupWorkspace();
    const def: JobDef = { key: "core.cleanup", label: "Uptime", cron: "", staleAfterMinutes: 15, timeoutSeconds: 1, retries: 0 };
    const min = (m: number) => new Date(Date.now() + m * 60_000);
    const check = (workerStarted: Date, now: Date) => checkStaleJobs(workspace.id, workerStarted, [def], now);
    const types = async () =>
      (await db.select().from(events).where(eq(events.workspaceId, workspace.id)).orderBy(events.createdAt)).map((e) => e.type);

    await check(min(-5), min(0)); // The worker just started.
    expect(await types()).toEqual([]);
    await check(min(-60), min(0));
    await check(min(-60), min(5));
    expect(await types()).toEqual(["job.stale"]);
    await runJob(def.key, ok, { workspaceId: workspace.id, triggeredBy: "schedule" });
    await check(min(-60), min(0));
    await check(min(-60), min(1));
    expect(await types()).toEqual(["job.stale", "job.recovered"]);
  });
});
