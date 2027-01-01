import { eq } from "drizzle-orm";
import { beforeAll, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { saveClient } from "@/core/clients/service";
import { db } from "@/core/db/client";
import { ackEvent, listSiteEvents } from "@/core/events/inbox";
import { emitEvent } from "@/core/events/service";
import { jobRuns } from "@/core/jobs/schema";
import { navFor } from "@/core/permissions/nav";
import { sites } from "@/core/sites/schema";
import { workspaces } from "@/core/workspaces/schema";
import { fail, pass } from "@/modules/monitoring/checks/types";
import { monitoringDefaults } from "@/modules/monitoring/config";
import { getDashboard, slowest } from "@/modules/monitoring/dashboard";
import { healthScore, type HealthProblem, type HealthWeights } from "@/modules/monitoring/health";
import { getLoadTimes } from "@/modules/monitoring/load-times";
import { merge, pausedSpans, siteDays, subtract } from "@/modules/monitoring/history";
import { siteEventText } from "@/modules/monitoring/problem-text";
import { checkResults, domainInfo, incidents } from "@/modules/monitoring/schema";
import { getSiteSummary } from "@/modules/monitoring/site-summary";
import { getSitesList } from "@/modules/monitoring/sites-list";
import { applyOutcome } from "@/modules/monitoring/state";
import config from "../next.config";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

describe("healthScore", () => {
  const score = (problems: HealthProblem[], w: HealthWeights = monitoringDefaults) => healthScore(problems, w);
  const down: HealthProblem = { tone: "bad", short: "Site down" };
  const hidden: HealthProblem = { tone: "bad", short: "Hidden from Google" };
  const expired: HealthProblem = { tone: "bad", short: "Domain expired 2 days ago" };
  const mail: HealthProblem = { tone: "warn", short: "Email records changed" };

  it("is 100 when nothing is wrong", () => expect(score([])).toEqual({ score: 100, breakdown: [] }));
  it.each([["down", down], ["hidden from Google", hidden], ["expired", expired]])("takes 4 for a critical problem: %s", (_, p) => expect(score([p]).score).toBe(96));
  it("takes half a point for a warning, and is never 100 with one open", () => {
    expect(score([mail])).toEqual({ score: 99, breakdown: [{ points: 0.5, reason: "1 warning", detail: "Email records changed" }] });
    expect(score([mail, mail]).score).toBe(99);
    expect(score([mail, mail, mail]).score).toBe(98);
  });
  it("groups the breakdown by severity", () => {
    expect(score([down, hidden, down, expired, mail])).toEqual({
      score: 83,
      breakdown: [
        { points: 16, reason: "4 critical problems", detail: "Site down (2), Hidden from Google, Domain expired 2 days ago" },
        { points: 0.5, reason: "1 warning", detail: "Email records changed" },
      ],
    });
    expect(score(["a", "b", "c", "d", "e"].map((short) => ({ tone: "warn", short }))).breakdown[0]!.detail).toBe("a, b, c, and 2 more");
  });
  it("stops at 0", () => expect(score(Array(60).fill(down)).score).toBe(0));
  it("follows the weights in the settings", () => expect(score([down, mail], { scoreCritical: 25, scoreWarning: 0 }).score).toBe(75));
});

it("tells the history of a site in plain words", () => {
  const span = { since: "2026-12-24T08:00:00Z", until: "2026-12-24T08:25:00Z" };
  const text = (type: string, payload: Record<string, unknown>) => siteEventText({ type: `monitoring.${type}`, payload });
  expect(text("site_down", { cause: "server error (HTTP 500)" })).toEqual({ title: "Site went down", text: "Server error (HTTP 500)." });
  expect(text("site_up", span)).toEqual({ title: "Site is back online", text: "It was down for 25 min." });
  expect(text("check_recovered", { check: "dns_mx", ...span })).toEqual({ title: "Solved: email records changed", text: "It lasted 25 min." });
  expect(text("check_recovered", { check: "ssl", ...span })!.title).toBe("Solved: SSL certificate is not valid");
  expect(text("expiry_urgent", { kind: "domain", name: "example.com", daysLeft: 7, expiresAt: "2026-12-31T00:00:00Z" })).toEqual({ title: "Domain was about to expire in 7 days", text: "example.com, 31 Dec 2026." });
  expect(text("hosting_changed", {})).toBeNull();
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
    const [{ load: l }, { sites: list }] = await Promise.all([getDashboard(owner, now), getSitesList(owner, now)]);
    expect(l.average).toBe((400 + 600 + 1500 + 800) / 4);
    expect(l.line).toHaveLength(24);
    expect(l.line.map((v, i) => [i, v]).filter(([, v]) => v !== null)).toEqual([[10, 800], [20, 1500], [22, 500]]);
    // 11:00, 10:48 and 09:00 in Cairo. Yesterday isn't here.
    expect(l.today.map((v, i) => [i, v]).filter(([, v]) => v !== null)).toEqual([[18, 1500], [21, 600], [22, 400]]);
    expect(list.find((s) => s.id === mine.id)!.loadMs).toBe(600);
  });

  it("knows the days: online, down, in trouble and without data", async () => {
    const [{ online }, { sites: list, dates }] = await Promise.all([getDashboard(owner, now), getSitesList(owner, now)]);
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
    expect(problems.open[1]).toMatchObject({ tone: "bad", short: "Monitoring network problem" });
    expect(health).toEqual({ score: 92, breakdown: [{ points: 8, reason: "2 critical problems", detail: "Site down, Monitoring network problem" }] });
    expect(glance).toMatchObject({ total: 2, working: 1, domain: 0, domainUnknown: 1, sslUnknown: 2 });
    expect(kpis.expiring).toMatchObject({ total: 1, expired: 0 });
    expect(kpis.expiring.days[4]).toBe(1);
    expect(checks.online).toEqual({ total: 2, passing: 1 });
  });

  it("gives the table a short reason", async () => {
    const { sites: list } = await getSitesList(owner, now);
    expect(list[0]).toMatchObject({ id: other.id, status: "down", reason: "Server error (HTTP 503)" });
    expect(list[1]).toMatchObject({ id: mine.id, reason: null });
  });

  it("gives the page of one site the same numbers as the table", async () => {
    const row = (await getSitesList(owner, now)).sites.find((s) => s.id === mine.id)!;
    const one = (await getSiteSummary(owner, mine.id, now))!;
    expect(one).toMatchObject({ status: row.status, loadMs: row.loadMs, domainDays: row.domainDays, problems: [] });
    expect(one.days.map((d) => d.status)).toEqual(row.days);
    expect(one.days.at(-1)!.date).toBe("24 Dec 2026");
    // 48 half hours up to now, 12:00 in Cairo.
    const times = await getLoadTimes(owner, mine.id, now);
    const { bars } = times.day;
    expect([bars[0]!.label, bars[47]!.label]).toEqual(["12:00", "11:30"]);
    expect(bars.flatMap((b, i) => (b.value === null ? [] : [[i, b.value]]))).toEqual([[21, 800], [45, 500]]);
    expect(times.day.average).toBe(600);
    // The one of 30 hours ago is only in the longer ranges.
    expect([times.week, times.month].map((r) => [r.bars.length, r.average])).toEqual([[84, 1700], [60, 1700]]);
    expect(times.week.bars.flatMap((b, i) => (b.value === null ? [] : [i]))).toEqual([68, 77, 83]);
    expect(times.month.bars.at(-1)!.label).toBe("24 Dec, 00:00");
    // Down for 2.4 hours, and slow once.
    expect([one.downMs / 3_600_000, one.incidents]).toEqual([2.4, 2]);
    await expect(getLoadTimes(clientUser, other.id, now)).rejects.toThrow();
    expect((await getSiteSummary(owner, other.id, now))!.problems).toMatchObject([{ short: "Site down", site: { id: other.id } }]);
    // Archived sites leave the lists, but their page still opens.
    const old = await addSite(owner, `${unique("old")}.com`);
    await db.update(sites).set({ archivedAt: now }).where(eq(sites.id, old.id));
    expect(await getSiteSummary(owner, old.id, now)).toMatchObject({ problems: [], loadMs: null });
    await expect(getSiteSummary(clientUser, other.id, now)).rejects.toThrow();
  });

  it("lists what happened to a site, for people who may see it", async () => {
    const list = await listSiteEvents(owner, other);
    expect(list).toMatchObject([{ tone: "bad", title: `${other.domain[0]!.toUpperCase()}${other.domain.slice(1)} is down` }]);
    expect(await listSiteEvents(owner, other, { except: ["monitoring.site_down"] })).toEqual([]);
    expect(await listSiteEvents(clientUser, other)).toEqual([]);
  });

  it("shows a client only their own sites, and nothing about the system or the team", async () => {
    const id = (await getDashboard(owner, now)).problems.open[0]!.id;
    await ackEvent(owner, id);
    const mineOnly = await getDashboard(clientUser, now);
    expect(mineOnly.total).toBe(1);
    expect((await getSitesList(clientUser, now)).sites.map((s) => s.id)).toEqual([mine.id]);
    expect(mineOnly.problems.open).toEqual([]);
    expect(mineOnly.load.average).toBe(600);
    expect(mineOnly.kpis.checksToday.total).toBeLessThan((await getDashboard(owner, now)).kpis.checksToday.total);
    expect((await getDashboard(owner, now)).problems.open.at(-1)).toMatchObject({ id, acked: true, canAck: false });
    const stranger = (await setupWorkspace()).owner.ctx;
    expect(await getDashboard(stranger, now)).toMatchObject({ total: 0, problems: { open: [], line: [] }, load: { average: null }, online: { percent: null }, health: { score: 100 } });
  });

  it("leaves a paused site out, except for what it still has to pay", async () => {
    await db.update(sites).set({ status: "paused" }).where(eq(sites.id, other.id));
    await db.insert(activityLog).values({ workspaceId: ws.workspace.id, actorLabel: "test", action: "site.pause", targetType: "site", targetId: other.id, createdAt: ago(48) });
    const [{ problems, health, glance }, { sites: list }] = await Promise.all([getDashboard(owner, now), getSitesList(owner, now)]);
    expect(problems.open.map((p) => p.group)).toEqual(["other"]);
    expect(health.breakdown.map((b) => b.detail)).toEqual(["Monitoring network problem"]);
    expect(glance.total).toBe(1);
    expect(list.find((s) => s.id === other.id)!.days.at(-1)).toBe("off");
  });
});

describe("today, in the workspace's time zone", () => {
  it("fills every half hour from local midnight to now, like the checks per hour", async () => {
    const ws = await setupWorkspace();
    await db.update(workspaces).set({ timezone: "Africa/Cairo" }).where(eq(workspaces.id, ws.workspace.id));
    const owner = await reload(ws.owner.ctx);
    const site = await addSite(owner, `${unique("tz")}.com`);
    const every = async (from: string, to: string, ms: number) => {
      const rows = [];
      for (let at = Date.parse(from); at <= Date.parse(to); at += 5 * 60_000) rows.push({ workspaceId: ws.workspace.id, siteId: site.id, check: "http", ok: true, ms, at: new Date(at) });
      await db.insert(checkResults).values(rows);
    };
    // Midnight in Cairo is 22:00 UTC, the day before.
    await every("2026-12-23T20:00:00Z", "2026-12-23T21:55:00Z", 9000);
    await every("2026-12-23T22:00:00Z", "2026-12-24T15:10:00Z", 500);

    const { load, kpis, clock } = await getDashboard(owner, new Date("2026-12-24T15:10:00Z"));
    expect(clock).toBe("17:10");
    expect(load.started).toBe(35);
    expect(load.today.slice(0, 35)).toEqual(Array(35).fill(500));
    expect(load.today.slice(35)).toEqual(Array(13).fill(null));
    expect(kpis.checksToday.hours).toEqual([...Array(17).fill(12), 3, ...Array(6).fill(0)]);

    // Still the 23rd in UTC, but the 24th in Cairo.
    const early = await getDashboard(owner, new Date("2026-12-23T22:40:00Z"));
    expect(early.clock).toBe("00:40");
    expect(early.load.today.filter((v) => v !== null)).toEqual([500, 500]);
    expect(early.load.started).toBe(2);
  });

  it("counts slow sites the same way in the number and in the bars", async () => {
    const ws = await setupWorkspace();
    await db.update(workspaces).set({ timezone: "Africa/Cairo" }).where(eq(workspaces.id, ws.workspace.id));
    const owner = await reload(ws.owner.ctx);
    const [a, b, paused] = await Promise.all(["a", "b", "c"].map((n) => addSite(owner, `${unique(n)}.com`)));
    const slow = (site: { id: string }, startedAt: string, resolvedAt: string | null) =>
      db.insert(incidents).values({ workspaceId: ws.workspace.id, siteId: site.id, kind: "slow", cause: "slow", startedAt: new Date(startedAt), resolvedAt: resolvedAt ? new Date(resolvedAt) : null });
    await slow(a!, "2026-12-23T20:00:00Z", "2026-12-23T23:30:00Z"); // From yesterday until 01:30.
    await slow(b!, "2026-12-24T06:50:00Z", null); // Since 08:50.
    await slow(a!, "2026-12-24T08:02:00Z", "2026-12-24T08:05:00Z"); // Over, in the hour we are in.
    await slow(paused!, "2026-12-24T06:00:00Z", null);
    await db.update(sites).set({ status: "paused" }).where(eq(sites.id, paused!.id));
    const { kpis: { slow: { sites: now, hours } } } = await getDashboard(owner, new Date("2026-12-24T08:15:00Z"));
    expect(now).toBe(1);
    expect(hours).toEqual([1, 1, 0, 0, 0, 0, 0, 0, 1, 1, 1, ...Array(13).fill(0)]);
    expect(hours[10]).toBe(now);
  });
});

it("sends old filter links to the Sites page", async () => {
  const rules = (await config.redirects!()) as { source: string; destination: string; has?: { type: string; key: string }[] }[];
  const go = (path: string, key?: string) => rules.find((r) => r.source === path && (!r.has || r.has.some((h) => h.key === key)))?.destination;
  for (const path of ["/dashboard", "/monitoring"]) for (const key of ["q", "status", "client", "user", "registrar", "hosting", "columns"]) expect(go(path, key)).toBe("/sites");
  expect(go("/monitoring")).toBe("/dashboard");
  expect(go("/dashboard")).toBeUndefined();
});

describe("search", () => {
  it("offers pages that are not in the menu, to those who may open them", async () => {
    const ws = await setupWorkspace();
    const find = async (key: "owner" | "developer" | "client") => navFor((await ws.add(key)).ctx).searchOnly.map((p) => p.label);
    expect(await find("owner")).toEqual(["Teams", "Email settings", "Telegram settings", "Notification rules", "Cleanup policies", "New request", "Add site", "Import sites", "Add client", "Add role", "Add renewal", "Add account", "Who opened passwords"]);
    expect(await find("client")).toEqual([]);
    expect(navFor(ws.owner.ctx).main[0]).toMatchObject({ label: "Dashboard", href: "/dashboard", keywords: expect.stringContaining("monitoring") });
  });
});
