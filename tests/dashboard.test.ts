import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { saveClient } from "@/core/clients/service";
import { db } from "@/core/db/client";
import { ackEvent } from "@/core/events/inbox";
import { emitEvent } from "@/core/events/service";
import { jobRuns } from "@/core/jobs/schema";
import { navFor } from "@/core/permissions/nav";
import { sites } from "@/core/sites/schema";
import { workspaces } from "@/core/workspaces/schema";
import { fail, pass } from "@/modules/monitoring/checks/types";
import { monitoringDefaults } from "@/modules/monitoring/config";
import { getDashboard, slowest } from "@/modules/monitoring/dashboard";
import { healthScore, type HealthInput } from "@/modules/monitoring/health";
import { merge, pausedSpans, siteDays, subtract } from "@/modules/monitoring/history";
import { checkResults, domainInfo, incidents } from "@/modules/monitoring/schema";
import { applyOutcome } from "@/modules/monitoring/state";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

describe("healthScore", () => {
  const none: HealthInput = { sitesDown: 0, warnings: 0, expiring: [], expired: 0 };
  const score = (o: Partial<HealthInput>) => healthScore({ ...none, ...o }, monitoringDefaults);

  it("is 100 when nothing is wrong", () => expect(score({})).toEqual({ score: 100, breakdown: [] }));
  it("explains every point, as in the approved design", () => {
    expect(score({ sitesDown: 1, warnings: 2, expiring: [{ name: "example.com", daysLeft: 5 }] })).toEqual({
      score: 94,
      breakdown: [
        { points: 4, reason: "1 site down" },
        { points: 1, reason: "2 warnings" },
        { points: 1, reason: "example.com expires in 5 days" },
      ],
    });
  });
  it("never hides a small problem, and always adds up", () => {
    const { score: s, breakdown } = score({ warnings: 1, expired: 1, expiring: [{ name: "a", daysLeft: 1 }, { name: "b", daysLeft: 7 }] });
    expect(breakdown).toContainEqual({ points: 1, reason: "1 warning" });
    expect(100 - breakdown.reduce((t, b) => t + b.points, 0)).toBe(s);
  });
  it("stops at 0", () => expect(score({ sitesDown: 60 }).score).toBe(0));
  it("follows the weights in the settings", () => expect(healthScore({ ...none, sitesDown: 1, warnings: 9 }, { ...monitoringDefaults, scoreDown: 25, scoreWarning: 0 }).score).toBe(75));
});

describe("history", () => {
  it("joins and cuts spans", () => {
    expect(merge([[5, 9], [1, 3], [2, 6]])).toEqual([[1, 9]]);
    expect(subtract([[0, 10]], [[2, 4], [8, 20]])).toEqual([[0, 2], [4, 8]]);
    expect(pausedSpans([{ paused: true, at: 2 }, { paused: false, at: 5 }, { paused: true, at: 8 }], 10)).toEqual([[2, 5], [8, 10]]);
  });
  it("tells a good day from a day without data", () => {
    const days: [number, number][] = [[0, 10], [10, 20], [20, 30], [30, 40], [40, 50], [50, 60]];
    const site = { createdAt: 12, down: [[22, 24], [23, 25], [41, 60]] as [number, number][], trouble: [[33, 34]] as [number, number][], paused: [[45, 60]] as [number, number][] };
    const out = siteDays(site, days, () => true, 55);
    expect(out.map((d) => d.status)).toEqual(["off", "ok", "bad", "warn", "bad", "off"]);
    expect(out[1]).toMatchObject({ watched: 8 });
    expect(out[2]).toMatchObject({ watched: 10, down: 3 });
    // The pause ends the outage, for us.
    expect(out[4]).toMatchObject({ watched: 5, down: 4 });
    expect(siteDays(site, days, (i) => i !== 1, 55)[1]!.status).toBe("off");
  });
});

it("highlights the slowest bars", () => {
  expect(slowest([null, null])).toEqual([]);
  expect(slowest([100, null, 110, 105])).toEqual([2]);
  expect(slowest([100, 100, 100, 400, 500, 100])).toEqual([3, 4]);
});

describe("getDashboard", () => {
  // Noon in Cairo on 24 December.
  const now = new Date("2026-12-24T10:00:00Z");
  const ago = (hours: number) => new Date(now.getTime() - hours * 3_600_000);
  type Site = Awaited<ReturnType<typeof addSite>>;
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: typeof ws.owner.ctx;
  let clientUser: typeof ws.owner.ctx;
  let mine: Site;
  let other: Site;
  const load = (site: Site, hours: number, ms: number, ok = true) =>
    db.insert(checkResults).values({ workspaceId: ws.workspace.id, siteId: site.id, check: "http", ok, ms, at: ago(hours) });

  beforeAll(async () => {
    ws = await setupWorkspace();
    await db.update(workspaces).set({ timezone: "Africa/Cairo" }).where(eq(workspaces.id, ws.workspace.id));
    owner = await reload(ws.owner.ctx);
    const client = await saveClient(owner, null, { name: unique("Client"), contactEmail: null, externalId: null });
    mine = await addSite(owner, `${unique("mine")}.com`, { clientId: client.id });
    other = await addSite(owner, `${unique("other")}.com`);
    for (const s of [mine, other]) await db.update(sites).set({ createdAt: ago(24 * 20) }).where(eq(sites.id, s.id));
    clientUser = await reload((await ws.add("client", { clientId: client.id })).ctx);
    // The checks ran on the last 10 days only.
    await db.insert(jobRuns).values(Array.from({ length: 10 }, (_, i) => ({ workspaceId: ws.workspace.id, job: "monitoring.uptime", status: "success" as const, startedAt: ago(24 * i + 1), finishedAt: ago(24 * i + 1) })));
    await load(mine, 1, 400);
    await load(mine, 1.2, 600);
    await load(other, 3, 1500);
    await load(other, 5, 9000, false); // An error page is not a load time.
    await load(mine, 13, 800); // Yesterday, 23:00.
    await load(mine, 30, 5000);
    await db.insert(incidents).values({ workspaceId: ws.workspace.id, siteId: mine.id, kind: "http", cause: "HTTP 500", startedAt: ago(24 * 3), resolvedAt: ago(24 * 3 - 2.4) });
    await db.insert(incidents).values({ workspaceId: ws.workspace.id, siteId: mine.id, kind: "slow", cause: "slow", startedAt: ago(24 * 5), resolvedAt: ago(24 * 5 - 1) });
    await applyOutcome(other, { results: { http: fail("HTTP 503", "server error (HTTP 503)") }, active: new Set(["http"]), attempts: 3, now: ago(0.2) });
    await applyOutcome(mine, { results: { http: pass() }, active: new Set(["http"]), attempts: 1, now: ago(0.2) });
    await emitEvent(db, { workspaceId: ws.workspace.id, module: "monitoring", type: "monitoring.monitor_network_issue", dedupeKey: "net", payload: { since: ago(1).toISOString(), failed: 2, checked: 2 } });
    await db.insert(domainInfo).values({ siteId: mine.id, workspaceId: ws.workspace.id, domain: mine.registrableDomain, expiresAt: new Date(now.getTime() + 5 * 86_400_000 - 1000), source: "rdap", checkedAt: ago(5) });
  });

  it("averages the real load times, in the workspace's time zone", async () => {
    const { load: l, sites: list } = await getDashboard(owner, now);
    expect(l.average).toBe((400 + 600 + 1500 + 800) / 4);
    expect(l.line).toHaveLength(24);
    expect(l.line.map((v, i) => [i, v]).filter(([, v]) => v !== null)).toEqual([[10, 800], [20, 1500], [22, 500]]);
    // 11:00, 10:48 and 09:00 in Cairo. Yesterday isn't here.
    expect(l.today.map((v, i) => [i, v]).filter(([, v]) => v !== null)).toEqual([[18, 1500], [21, 600], [22, 400]]);
    expect(list.find((s) => s.id === mine.id)!.loadMs).toBe(600);
  });

  it("knows the days: online, down, in trouble and without data", async () => {
    const { sites: list, online, dates } = await getDashboard(owner, now);
    const days = list.find((s) => s.id === mine.id)!.days;
    expect(days).toHaveLength(90);
    expect(dates.at(-1)).toBe("24 Dec 2026");
    expect(days.slice(-10)).toEqual(["ok", "ok", "ok", "ok", "warn", "ok", "bad", "ok", "ok", "ok"]);
    expect(new Set(days.slice(0, -10))).toEqual(new Set(["off"]));
    expect(online.line.slice(0, 20)).toEqual(Array(20).fill(null));
    // One of two sites was down for 2.4 of 24 hours.
    expect(online.line.at(-4)).toBe(95);
    expect(online.percent).toBeLessThan(100);
  });

  it("lists the open problems, the worst first, and the score adds up", async () => {
    const { problems, health, glance, kpis, checks } = await getDashboard(owner, now);
    expect(problems.open[0]).toMatchObject({ group: "down", tone: "bad", title: "Site is down · 12 min", text: "Server error (HTTP 503). We checked it 3 times to be sure.", site: { id: other.id }, canAck: true });
    expect(problems.open).toHaveLength(2);
    expect(problems.line).toHaveLength(29);
    expect(health.breakdown).toEqual([{ points: 4, reason: "1 site down" }, { points: 1, reason: "1 warning" }, { points: 1, reason: `${mine.registrableDomain} expires in 5 days` }]);
    expect(health.score).toBe(94);
    expect(glance).toMatchObject({ total: 2, working: 1, domain: 0, domainUnknown: 1, sslUnknown: 2 });
    expect(kpis.expiring).toMatchObject({ total: 1, expired: 0 });
    expect(kpis.expiring.days[4]).toBe(1);
    expect(checks.online).toEqual({ total: 2, passing: 1 });
  });

  it("shows a client only their own sites, and nothing about the system or the team", async () => {
    const id = (await getDashboard(owner, now)).problems.open[0]!.id;
    await ackEvent(owner, id);
    const mineOnly = await getDashboard(clientUser, now);
    expect(mineOnly.sites.map((s) => s.id)).toEqual([mine.id]);
    expect(mineOnly.problems.open).toEqual([]);
    expect(mineOnly.load.average).toBe(600);
    expect(mineOnly.kpis.checksToday.total).toBeLessThan((await getDashboard(owner, now)).kpis.checksToday.total);
    expect((await getDashboard(owner, now)).problems.open.at(-1)).toMatchObject({ id, acked: true, canAck: false });
    const stranger = (await setupWorkspace()).owner.ctx;
    expect(await getDashboard(stranger, now)).toMatchObject({ sites: [], problems: { open: [], line: [] }, load: { average: null }, online: { percent: null }, health: { score: 100 } });
  });

  it("leaves a paused site out, except for what it still has to pay", async () => {
    await db.update(sites).set({ status: "paused" }).where(eq(sites.id, other.id));
    await db.insert(activityLog).values({ workspaceId: ws.workspace.id, actorLabel: "test", action: "site.pause", targetType: "site", targetId: other.id, createdAt: ago(48) });
    const { problems, health, glance, sites: list } = await getDashboard(owner, now);
    expect(problems.open.map((p) => p.group)).toEqual(["other"]);
    expect(health.breakdown.map((b) => b.reason)).not.toContain("1 site down");
    expect(glance.total).toBe(1);
    expect(list.find((s) => s.id === other.id)!.days.at(-1)).toBe("off");
  });
});

describe("search", () => {
  it("offers pages that are not in the menu, to those who may open them", async () => {
    const ws = await setupWorkspace();
    const find = async (key: "owner" | "developer" | "client") => navFor((await ws.add(key)).ctx).searchOnly.map((p) => p.label);
    expect(await find("owner")).toEqual(["Add site", "Import sites", "Add client", "Add role", "Add renewal"]);
    expect(await find("client")).toEqual([]);
    expect(navFor(ws.owner.ctx).main[0]).toMatchObject({ label: "Dashboard", href: "/dashboard", keywords: expect.stringContaining("monitoring") });
  });
});
