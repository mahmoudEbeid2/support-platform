import { and, eq } from "drizzle-orm";
import { expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { emitEvent } from "@/core/events/service";
import { jobRuns } from "@/core/jobs/schema";
import { siteAccess, sites } from "@/core/sites/schema";
import { getDashboard } from "@/modules/monitoring/dashboard";
import { incidents } from "@/modules/monitoring/schema";
import { getSiteMonitoring, markFalseAlarm, undoFalseAlarm } from "@/modules/monitoring/service";
import { getSiteHistory } from "@/modules/monitoring/site-history";
import { getSiteSummary } from "@/modules/monitoring/site-summary";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

it("takes a false alarm out of the numbers, and keeps it in the history", async () => {
  const now = new Date("2026-12-24T10:00:00Z");
  const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
  const ws = await setupWorkspace();
  const owner = ws.owner.ctx;
  const workspaceId = ws.workspace.id;
  const site = await addSite(owner, `${unique("alarm")}.com`);
  await db.update(sites).set({ createdAt: ago(24 * 10) }).where(eq(sites.id, site.id));
  await db.insert(jobRuns).values({ workspaceId, job: "monitoring.uptime", status: "success", startedAt: ago(30) });
  const add = async (kind: string, from: number, to: number | null) => (await db.insert(incidents).values({ workspaceId, siteId: site.id, kind, cause: "timeout while connecting", startedAt: ago(from), resolvedAt: to === null ? null : ago(to) }).returning())[0]!;
  const alarm = await add("http", 30, 29);
  const open = await add("slow", 1, null);
  await emitEvent(db, { workspaceId, siteId: site.id, module: "monitoring", type: "monitoring.site_down", dedupeKey: unique("e"), payload: { check: "http", cause: alarm.cause, since: alarm.startedAt.toISOString() } });

  const numbers = async () => {
    const s = (await getSiteSummary(owner, site.id, now))!;
    return { online: s.online, downMs: s.downMs, incidents: s.incidents, bad: s.days.filter((d) => d.status === "bad").length };
  };
  const before = await numbers();
  expect(before).toMatchObject({ downMs: 3_600_000, incidents: 2, bad: 1 });
  expect(before.online).toBeLessThan(100);

  await expect(markFalseAlarm(owner, open.id)).rejects.toThrow("still open");
  const client = await ws.add("client");
  await db.insert(siteAccess).values({ workspaceId, siteId: site.id, userId: client.ctx.id });
  const limited = await reload(client.ctx);
  await expect(markFalseAlarm(limited, alarm.id)).rejects.toThrow("permission");
  await expect(markFalseAlarm((await setupWorkspace()).owner.ctx, alarm.id)).rejects.toThrow("not found");
  expect(await numbers()).toEqual(before);

  await markFalseAlarm(owner, alarm.id);
  // A second click changes nothing.
  await markFalseAlarm(owner, alarm.id);
  expect(await numbers()).toEqual({ online: 100, downMs: 0, incidents: 1, bad: 0 });
  expect((await getDashboard(owner, now))).toBeTruthy();

  const listed = async (user: typeof owner) => (await getSiteMonitoring(user, site.id)).incidents.find((i) => i.id === alarm.id)!.falseAlarm;
  expect(await listed(owner)).toEqual({ by: owner.email });
  expect(await listed(limited)).toEqual({ by: null });

  const history = async (user: typeof owner) => (await getSiteHistory(user, site, { limit: 20 })).entries;
  expect((await history(owner)).find((e) => e.by === "checks")).toMatchObject({ title: "Site went down", falseAlarm: { by: owner.email } });
  expect((await history(owner)).filter((e) => e.by === "person" && e.action === "monitoring.false_alarm")).toHaveLength(1);
  expect((await history(limited))).toMatchObject([{ title: "Site went down", falseAlarm: { by: null } }]);
  const log = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, workspaceId), eq(activityLog.action, "monitoring.false_alarm"))).orderBy(activityLog.createdAt);
  expect(log).toMatchObject([{ actorUserId: owner.id, targetId: site.id, data: { check: "HTTP", cause: "timeout while connecting" } }]);

  // Undo: everything is as before, and both steps stay in the history.
  await expect(undoFalseAlarm(limited, alarm.id)).rejects.toThrow("permission");
  await expect(undoFalseAlarm((await setupWorkspace()).owner.ctx, alarm.id)).rejects.toThrow("not found");
  expect(await listed(owner)).not.toBeNull();
  await undoFalseAlarm(owner, alarm.id);
  await undoFalseAlarm(owner, alarm.id);
  expect(await numbers()).toEqual(before);
  expect(await listed(owner)).toBeNull();
  const after = await history(owner);
  expect(after.find((e) => e.by === "checks")).toMatchObject({ title: "Site went down", falseAlarm: null });
  expect(after.flatMap((e) => (e.by === "person" && e.action.startsWith("monitoring.false_alarm") ? [e.action] : []))).toEqual(["monitoring.false_alarm_undo", "monitoring.false_alarm"]);
  // And it can be marked again.
  await markFalseAlarm(owner, alarm.id);
  expect((await numbers()).online).toBe(100);
});
