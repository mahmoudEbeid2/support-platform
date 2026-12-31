import { and, asc, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { renderEvent } from "@/core/events/service";
import type { FetchResult } from "@/core/http/safe-fetch";
import { ackEvent, listOpenEvents } from "@/core/events/inbox";
import { runJob } from "@/core/jobs/runner";
import type { CurrentUser } from "@/core/permissions/can";
import { sites } from "@/core/sites/schema";
import { updateModuleSettings, updateWorkspaceSettings } from "@/core/settings/service";
import { setSiteArchived, setSiteStatus } from "@/core/sites/service";
import { monitoringDefaults } from "@/modules/monitoring/config";
import { checkResults, checkState, incidents, siteCheckSettings, siteState } from "@/modules/monitoring/schema";
import { applyOutcome } from "@/modules/monitoring/state";
import { cleanupResults, runUptime } from "@/modules/monitoring/uptime";
import { addSite, setupWorkspace, unique } from "./helpers";

const MIN = 60_000;
const HTML = `<html><body>${"<p>Hello</p>".repeat(100)}</body></html>`;
type Answer = number | "timeout" | "challenge" | { body?: string; url?: string };

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let owner: CurrentUser;
/** What each host answers: a fixed answer, or a list used one by one (the last one repeats). */
let answers: Record<string, Answer | Answer[]>;
let nxdomain: Set<string>;
let networkDown: boolean;
let clock: Date;
let requests: string[];

beforeEach(async () => {
  ws = await setupWorkspace();
  owner = ws.owner.ctx;
  answers = {};
  nxdomain = new Set();
  networkDown = false;
  requests = [];
  clock = new Date("2026-12-23T18:40:00Z");
});

const deps = {
  retryDelayMs: 0,
  now: () => clock,
  resolve: async (host: string) => {
    if (nxdomain.has(host)) throw Object.assign(new Error("nx"), { code: "ENOTFOUND" });
    return ["1.2.3.4"];
  },
  get: async (url: string): Promise<FetchResult> => {
    const host = new URL(url).hostname;
    requests.push(host);
    const list = answers[host] ?? 200;
    const a = Array.isArray(list) ? (list.length > 1 ? list.shift()! : list[0]!) : list;
    if (networkDown || a === "timeout") throw new DOMException("x", "TimeoutError");
    if (a === "challenge") return { status: 403, url, headers: new Headers({ "cf-mitigated": "challenge" }), body: "" };
    if (typeof a === "number") return { status: a, url, headers: new Headers(), body: HTML };
    return { status: 200, url: a.url ?? url, headers: new Headers(), body: a.body ?? HTML };
  },
};
const run = (siteId?: string) => runUptime({ workspaceId: ws.workspace.id, siteId, signal: new AbortController().signal }, deps);
const later = (minutes: number) => (clock = new Date(clock.getTime() + minutes * MIN));
const newSite = () => addSite(owner, `${unique("s")}.com`);
/** Healthy neighbours, so one broken site is not a mass failure. */
const neighbours = async (n = 2) => {
  for (let i = 0; i < n; i++) await newSite();
};
const sent = async () => db.select().from(events).where(eq(events.workspaceId, ws.workspace.id)).orderBy(asc(events.createdAt));
const types = async () => (await sent()).map((e) => e.type.replace("monitoring.", ""));
const stateOf = async (siteId: string) => (await db.select().from(siteState).where(eq(siteState.siteId, siteId)))[0];
const openIncidents = (siteId: string) => db.select().from(incidents).where(and(eq(incidents.siteId, siteId), isNull(incidents.resolvedAt)));
const rendered = async (siteDomain: string) =>
  (await sent()).map((e) => renderEvent("monitoring", { ...e, site: { id: e.siteId ?? "x", name: siteDomain, domain: siteDomain } }, "Africa/Cairo"));

describe("retry", () => {
  it("stays quiet after one or two transient failures", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = ["timeout", 500, 200];
    await run();
    expect(await types()).toEqual([]);
    expect(await stateOf(site.id)).toMatchObject({ status: "up", downSince: null });
    expect(requests.filter((h) => h === site.domain)).toHaveLength(3);
    // Healthy sites are fetched once.
    expect(requests).toHaveLength(5);
  });

  it("doesn't repeat what is already known to be down", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = 500;
    await run();
    requests = [];
    await run();
    expect(requests.filter((h) => h === site.domain)).toHaveLength(1);
  });
});

describe("down and up", () => {
  it("sends one alert when it goes down and one when it is back, with the duration", async () => {
    await neighbours();
    const site = await newSite();
    await run();
    expect(await types()).toEqual([]);

    later(5);
    const downAt = clock;
    answers[site.domain] = "timeout";
    await run();
    later(5);
    await run();
    later(5);
    // Another cause while it is still down: no new alert.
    answers[site.domain] = 500;
    await run();
    expect(await types()).toEqual(["site_down"]);
    expect(await stateOf(site.id)).toMatchObject({ status: "down", downSince: downAt, consecutiveFailures: 3, lastHttpStatus: 500 });
    expect(await openIncidents(site.id)).toMatchObject([{ kind: "http", startedAt: downAt, cause: "server error (HTTP 500)" }]);

    later(7);
    answers[site.domain] = 200;
    await run();
    later(5);
    await run();
    expect(await types()).toEqual(["site_down", "site_up"]);
    expect(await stateOf(site.id)).toMatchObject({ status: "up", downSince: null, consecutiveFailures: 0, lastError: null });
    expect(await openIncidents(site.id)).toEqual([]);

    const [down, up] = await rendered(site.domain);
    expect(down).toEqual({
      title: `🔴 ${site.domain} is down`,
      lines: ["Check: HTTP — timeout after 15s (3 attempts)", "Since: 23 Dec 20:45"],
      actions: [{ label: "Open site", href: `https://support.test/sites/${site.id}` }],
    });
    expect(up!.title).toBe(`🟢 ${site.domain} is back after 17 minutes`);
    // The alert closes by itself.
    expect((await sent()).find((e) => e.type === "monitoring.site_down")?.resolvedAt).not.toBeNull();
  });

  it("alerts for a new site whose domain doesn't exist, on every channel, and leaves the real one up", async () => {
    const real = await newSite();
    const fake = await newSite();
    nxdomain.add(fake.domain);
    await run();
    expect((await stateOf(real.id))?.status).toBe("up");
    expect((await stateOf(fake.id))?.status).toBe("down");
    expect(await types()).toEqual(["site_down"]);
    const queued = await db.select().from(notifications).where(eq(notifications.workspaceId, ws.workspace.id));
    expect(queued).toMatchObject([{ channel: "email", recipient: ws.owner.user.email }]);
    expect((await rendered(fake.domain))[0]!.lines[0]).toBe("Check: DNS — the domain does not exist (NXDOMAIN) (3 attempts)");
  });

  it("gives one alert when two checks fail for the same reason", async () => {
    await neighbours();
    const site = await newSite();
    const wordpress = '<body id="error-page"><div class="wp-die-message">There has been a critical error</div></body>';
    const get = async (url: string) => {
      const res = await deps.get(url);
      return url.includes(site.domain) ? { ...res, status: 500, body: wordpress } : res;
    };
    await runUptime({ workspaceId: ws.workspace.id, signal: new AbortController().signal }, { ...deps, get });
    expect(await types()).toEqual(["site_down"]);
    expect((await openIncidents(site.id)).map((i) => i.kind).sort()).toEqual(["http", "wp_error"]);
    expect((await sent())[0]!.payload).toMatchObject({ check: "wp_error", cause: "WordPress critical error" });
  });

  it("treats blocked as neither down nor back", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = "challenge";
    await run();
    expect(await stateOf(site.id)).toMatchObject({ status: "blocked", downSince: null });
    expect(await types()).toEqual([]);

    answers[site.domain] = 500;
    await run();
    answers[site.domain] = "challenge";
    later(5);
    await run();
    expect(await types()).toEqual(["site_down"]);
    answers[site.domain] = 200;
    later(5);
    await run();
    expect(await types()).toEqual(["site_down", "site_up"]);
    expect((await rendered(site.domain))[1]!.title).toContain("back after 10 minutes");
  });

  it("checks a paused site without alerting, and leaves an archived one alone", async () => {
    const paused = await newSite();
    const archived = await newSite();
    await setSiteStatus(owner, paused.id, "paused");
    await setSiteArchived(owner, archived.id, true);
    expect(await run()).toEqual({ processed: 1, errors: [] });
    expect(await stateOf(paused.id)).toMatchObject({ status: "up" });
    expect(await run(archived.id)).toEqual({ processed: 0, errors: [] });
    expect(requests.some((r) => r.includes(archived.domain))).toBe(false);
    // Archived after the run had already loaded its list.
    await applyOutcome(archived, { results: {}, active: new Set(), attempts: 1, now: clock });
    expect(await stateOf(archived.id)).toBeUndefined();
  });

  it("checks one site for Check now", async () => {
    await neighbours();
    const site = await newSite();
    expect(await run(site.id)).toEqual({ processed: 1, errors: [] });
    expect(requests).toEqual([site.domain]);
  });
});

describe("daily reminder", () => {
  it("comes once a day while the incident is open", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = 500;
    await run();
    later(23 * 60);
    await run();
    expect(await types()).toEqual(["site_down"]);
    later(60);
    await run();
    later(5);
    await run();
    expect(await types()).toEqual(["site_down", "reminder"]);
    expect((await rendered(site.domain))[1]!.title).toBe(`🔴 Reminder: ${site.domain} is still down`);
    later(24 * 60);
    await run();
    expect(await types()).toEqual(["site_down", "reminder", "reminder"]);
    // Only the latest one waits in the open list.
    expect((await sent()).filter((e) => e.type === "monitoring.reminder" && !e.resolvedAt)).toHaveLength(1);
    answers[site.domain] = 200;
    later(5);
    await run();
    expect((await sent()).filter((e) => !e.resolvedAt).map((e) => e.type)).toEqual(["monitoring.site_up"]);
  });
});

describe("acknowledge", () => {
  const ackLatest = async (type: string) => ackEvent(owner, (await sent()).findLast((e) => e.type === `monitoring.${type}`)!.id);

  it("stops the reminders of the outage, but keeps the event open until the site is back", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = "timeout";
    await run();
    await ackLatest("site_down");
    // The same outage with another cause is still the acknowledged problem.
    answers[site.domain] = 500;
    nxdomain.add(site.domain);
    for (let day = 0; day < 3; day++) {
      later(24 * 60);
      await run();
    }
    expect(await types()).toEqual(["site_down"]);
    expect(await listOpenEvents(owner, "monitoring")).toMatchObject([{ canAck: false, ackedAt: expect.any(Date), ackedBy: ws.owner.user.email }]);

    nxdomain.clear();
    answers[site.domain] = 200;
    later(5);
    await run();
    expect(await types()).toEqual(["site_down", "site_up"]);
    expect(await listOpenEvents(owner, "monitoring")).toEqual([]);

    // The next outage is a new problem: it reminds again.
    answers[site.domain] = 500;
    later(5);
    await run();
    later(24 * 60);
    await run();
    expect(await types()).toEqual(["site_down", "site_up", "site_down", "reminder"]);
    // Acknowledging the reminder works too.
    await ackLatest("reminder");
    later(24 * 60);
    await run();
    expect(await types()).toHaveLength(4);
  });

  it("silences only the acknowledged incident of a site", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = { url: "https://casino.example/" };
    await run();
    await ackLatest("check_failing");
    later(5);
    answers[site.domain] = 500;
    await run();
    later(25 * 60);
    await run();
    const reminder = (await sent()).at(-1)!;
    expect(await types()).toEqual(["check_failing", "site_down", "reminder"]);
    expect(reminder.payload.incidents).toMatchObject([{ check: "http" }]);
  });
});

describe("blocked for a long time", () => {
  it("warns once after an hour and once when it answers again", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = "challenge";
    await run();
    later(55);
    await run();
    expect(await types()).toEqual([]);
    later(5);
    await run();
    later(48 * 60);
    await run();
    expect(await types()).toEqual(["site_blocked"]);
    expect(await stateOf(site.id)).toMatchObject({ status: "blocked", downSince: null });
    answers[site.domain] = 200;
    later(60);
    await run();
    later(5);
    await run();
    expect(await types()).toEqual(["site_blocked", "site_unblocked"]);
    const [blocked, unblocked] = await rendered(site.domain);
    expect(blocked!.title).toBe(`🟡 ${site.domain} blocks our checks`);
    expect(blocked!.lines[1]).toBe("Since: 23 Dec 20:40");
    expect(unblocked!.lines).toEqual(["It blocked us for 2 days 2 hours."]);
    expect(await openIncidents(site.id)).toEqual([]);
    expect(await listOpenEvents(owner, "monitoring")).toEqual([]);
  });

  it("starts counting again after a normal answer, and uses the setting", async () => {
    await updateModuleSettings(owner, "monitoring", { ...monitoringDefaults, blockedAlertMinutes: 10 });
    await neighbours();
    const site = await newSite();
    for (const answer of ["challenge", 200, "challenge", "challenge"] as const) {
      answers[site.domain] = answer;
      await run();
      later(5);
    }
    expect(await types()).toEqual([]);
    await run();
    expect(await types()).toEqual(["site_blocked"]);
  });

  it("sends one recovery when the site was also down", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = 500;
    await run();
    answers[site.domain] = "challenge";
    later(5);
    await run();
    later(60);
    await run();
    answers[site.domain] = 200;
    later(5);
    await run();
    expect(await types()).toEqual(["site_down", "site_blocked", "site_up"]);
  });

  it("becomes a normal down alert when the site breaks", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = "challenge";
    await run();
    later(60);
    await run();
    answers[site.domain] = 500;
    later(5);
    await run();
    expect(await types()).toEqual(["site_blocked", "site_down"]);
    expect((await openIncidents(site.id)).map((i) => i.kind)).toEqual(["http"]);
  });
});

describe("warnings", () => {
  it("reports a redirect once, without marking the site down", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = { url: "https://casino.example/" };
    await run();
    later(5);
    await run();
    expect(await types()).toEqual(["check_failing"]);
    expect((await stateOf(site.id))?.status).toBe("up");
    answers[site.domain] = 200;
    later(5);
    await run();
    expect(await types()).toEqual(["check_failing", "check_recovered"]);
    expect((await rendered(site.domain))[1]!.lines).toEqual(["The problem lasted 10 minutes."]);
  });

  it("waits for three slow runs in a row", async () => {
    const site = await newSite();
    const active = new Set(["http", "slow"] as const);
    const step = (slow: boolean) =>
      applyOutcome(site, {
        active, attempts: 1, now: later(5),
        results: {
          http: { ok: true, status: "ok", details: "" },
          slow: slow ? { ok: false, status: "fail", details: "took 6s", error: "Slow" } : { ok: true, status: "ok", details: "" },
        },
      });
    for (const slow of [true, true, false, true, true]) await step(slow);
    expect(await types()).toEqual([]);
    await step(true);
    await step(true);
    expect(await types()).toEqual(["check_failing"]);
    await step(false);
    expect(await types()).toEqual(["check_failing", "check_recovered"]);
  });

  it("closes quietly when the failing check is turned off", async () => {
    await neighbours();
    const site = await newSite();
    nxdomain.add(site.domain);
    await run();
    await db.insert(siteCheckSettings).values({ siteId: site.id, check: "dns", workspaceId: ws.workspace.id, enabled: false });
    later(5);
    await run();
    expect(await types()).toEqual(["site_down"]);
    expect(await openIncidents(site.id)).toEqual([]);
    expect(await stateOf(site.id)).toMatchObject({ status: "up", downSince: null });
  });
});

describe("network sanity check", () => {
  it("sends one event and changes no site when our own network is down", async () => {
    const list = [await newSite(), await newSite(), await newSite()];
    await run();
    const before = await Promise.all(list.map((s) => stateOf(s.id)));
    networkDown = true;
    later(5);
    expect((await run()).errors).toHaveLength(1);
    later(5);
    await run();
    expect(await types()).toEqual(["monitor_network_issue"]);
    expect(await Promise.all(list.map((s) => stateOf(s.id)))).toEqual(before);
    expect(await db.select().from(incidents).where(eq(incidents.workspaceId, ws.workspace.id))).toEqual([]);

    networkDown = false;
    later(5);
    await run();
    expect(await types()).toEqual(["monitor_network_issue", "monitor_network_recovered"]);
    expect((await sent())[0]!.resolvedAt).not.toBeNull();
    // A second outage alerts again.
    networkDown = true;
    later(60);
    await run();
    expect(await types()).toEqual(["monitor_network_issue", "monitor_network_recovered", "monitor_network_issue"]);
  });

  it("also protects the sites when the network dies in the middle of a run", async () => {
    await neighbours(5);
    for (let i = 0; i < 3; i++) answers[(await newSite()).domain] = "timeout";
    for (const h of ["www.cloudflare.com", "www.google.com", "www.wikipedia.org"]) answers[h] = "timeout";
    await run();
    expect(await types()).toEqual(["monitor_network_issue"]);
  });

  const CONTROLS = ["www.cloudflare.com", "www.google.com", "www.wikipedia.org"];
  /** One answer for each time the network is checked. */
  const controls = (...list: Answer[]) => CONTROLS.forEach((h) => (answers[h] = [...list]));

  it("doesn't mark a single site as down when our network is down", async () => {
    const site = await newSite();
    await run();
    const before = await stateOf(site.id);
    networkDown = true;
    later(5);
    const result = await run();
    expect(result.errors).toHaveLength(1);
    expect(await types()).toEqual(["monitor_network_issue"]);
    expect(await stateOf(site.id)).toEqual(before);
    expect(await openIncidents(site.id)).toEqual([]);
  });

  it("marks a single site as down when it times out and our network works", async () => {
    const site = await newSite();
    await run();
    answers[site.domain] = "timeout";
    later(5);
    await run();
    expect(await types()).toEqual(["site_down"]);
    expect(await stateOf(site.id)).toMatchObject({ status: "down", downSince: clock });
    expect(requests).toEqual(expect.arrayContaining(CONTROLS));
  });

  it("asks about our network for one site among many, and still handles the others", async () => {
    await neighbours(6);
    const [timedOut, broken] = [await newSite(), await newSite()];
    answers[timedOut.domain] = "timeout";
    answers[broken.domain] = 500;
    controls("timeout");
    expect(await run()).toMatchObject({ processed: 7, errors: [{ message: expect.stringContaining("1 of 8 sites") }] });
    // The server error is an answer, so it counts.
    expect((await types()).sort()).toEqual(["monitor_network_issue", "site_down"]);
    expect((await stateOf(broken.id))!.status).toBe("down");
    expect(await stateOf(timedOut.id)).toBeUndefined();

    // Our network is back and the site still doesn't answer.
    controls(200);
    later(5);
    await run();
    expect((await types()).sort()).toEqual(["monitor_network_issue", "monitor_network_recovered", "site_down", "site_down"]);
    expect((await stateOf(timedOut.id))!.status).toBe("down");
  });

  it("doesn't believe a timeout when our network only came back during the last attempt", async () => {
    const site = await newSite();
    answers[site.domain] = "timeout";
    // Before the last attempt and after it.
    controls("timeout", 200);
    await run();
    expect(await types()).toEqual(["monitor_network_issue"]);
    expect(await stateOf(site.id)).toBeUndefined();
  });

  it("doesn't ask about our network when the site answers with an error", async () => {
    await neighbours();
    const site = await newSite();
    answers[site.domain] = 500;
    await run();
    expect(await types()).toEqual(["site_down"]);
    expect(requests.filter((h) => CONTROLS.includes(h))).toEqual([]);
  });

  it("believes a mass failure when the control URLs answer", async () => {
    const list = [await newSite(), await newSite(), await newSite()];
    for (const s of list) answers[s.domain] = 500;
    // Any answer proves that the network works.
    answers["www.cloudflare.com"] = 403;
    await run();
    expect(await types()).toEqual(["site_down", "site_down", "site_down"]);
  });
});

describe("shared hosting outage", () => {
  // 3 of 10 trips the "several at once" rule, 7 of 10 the "more than half" rule.
  it.each([3, 7])("alerts normally for %i of 10 sites when a control URL answers", async (n) => {
    await updateWorkspaceSettings(owner, { name: "Test", timezone: "Africa/Cairo", settings: { alertEmails: ["ops@example.com"], telegramChatId: "-100123" } });
    const all: Awaited<ReturnType<typeof newSite>>[] = [];
    for (let i = 0; i < 10; i++) all.push(await newSite());
    const broken = all.slice(0, n);
    await run();
    later(5);
    for (const s of broken) answers[s.domain] = "timeout";
    // One working control URL is enough.
    answers["www.cloudflare.com"] = "timeout";
    answers["www.google.com"] = "timeout";
    requests = [];
    await run();
    expect(requests).toContain("www.wikipedia.org");

    const byId = (list: { id: string }[]) => list.map((s) => s.id).sort();
    expect((await sent()).map((e) => e.type)).toEqual(Array(n).fill("monitoring.site_down"));
    expect((await sent()).map((e) => e.siteId!).sort()).toEqual(byId(broken));
    for (const s of all) expect((await stateOf(s.id))?.status).toBe(broken.includes(s) ? "down" : "up");
    for (const s of broken) expect(await openIncidents(s.id)).toHaveLength(1);
    const queued = await db.select().from(notifications).where(eq(notifications.workspaceId, ws.workspace.id));
    expect(queued.filter((q) => q.channel === "email" && q.recipient === "ops@example.com")).toHaveLength(n);
    expect(queued.filter((q) => q.channel === "telegram")).toHaveLength(n);

    for (const s of broken) answers[s.domain] = 200;
    later(5);
    await run();
    expect((await types()).filter((t) => t === "site_up")).toHaveLength(n);
  });
});

describe("the job", () => {
  it("counts as done for the watchdog during a network problem", async () => {
    await newSite();
    networkDown = true;
    const status = await runJob("monitoring.uptime", (ctx) => runUptime(ctx, deps), { workspaceId: ws.workspace.id, triggeredBy: "schedule" });
    expect(status).toBe("partial");
  });

  it("handles 100 sites with bounded concurrency, and one bad site doesn't stop the rest", async () => {
    const names = Array.from({ length: 100 }, () => `${unique("s")}.com`);
    await db.insert(sites).values(
      names.map((domain) => ({ workspaceId: ws.workspace.id, name: domain, domain, registrableDomain: domain, url: `https://${domain}/` })),
    );
    const bad = await newSite();
    let running = 0;
    let peak = 0;
    const get = async (url: string) => {
      peak = Math.max(peak, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      const res = await deps.get(url);
      return url.includes(bad.domain) ? { ...res, url: "not a url" } : res;
    };
    const result = await runUptime({ workspaceId: ws.workspace.id, signal: new AbortController().signal }, { ...deps, get });
    expect(peak).toBe(10);
    expect(result).toMatchObject({ processed: 100, errors: [{ siteId: bad.id }] });
  });

  it("writes nothing when it is stopped", async () => {
    const site = await newSite();
    await expect(runUptime({ workspaceId: ws.workspace.id, signal: AbortSignal.abort(new Error("stop")) }, deps)).rejects.toThrow("stop");
    expect(await stateOf(site.id)).toBeUndefined();
  });

  it("deletes results older than 14 days only", async () => {
    const site = await newSite();
    await run();
    const n = (await db.select().from(checkResults).where(eq(checkResults.siteId, site.id))).length;
    const ctx = { workspaceId: ws.workspace.id, signal: new AbortController().signal };
    expect((await cleanupResults(ctx, new Date(clock.getTime() + 13 * 1440 * MIN))).processed).toBe(0);
    expect((await cleanupResults(ctx, new Date(clock.getTime() + 15 * 1440 * MIN))).processed).toBe(n);
    expect(await db.select().from(checkState).where(eq(checkState.siteId, site.id))).toHaveLength(n);
  });
});
