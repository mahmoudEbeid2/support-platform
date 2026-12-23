import { and, asc, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { renderEvent } from "@/core/events/service";
import type { FetchResult } from "@/core/http/safe-fetch";
import { runJob } from "@/core/jobs/runner";
import type { CurrentUser } from "@/core/permissions/can";
import { sites } from "@/core/sites/schema";
import { setSiteArchived, setSiteStatus } from "@/core/sites/service";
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
  (await sent()).map((e) => renderEvent("monitoring", { ...e, site: { id: e.siteId ?? "x", name: "x", domain: siteDomain } }, "Africa/Cairo"));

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
      actions: [{ label: "Open site", href: `https://support.test/sites/${site.id}/monitoring` }],
    });
    expect(up!.title).toBe(`🟢 ${site.domain} is back after 17 minutes`);
    // The alert closes by itself.
    expect((await sent()).find((e) => e.type === "monitoring.site_down")?.ackedAt).not.toBeNull();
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

  it("skips paused and archived sites", async () => {
    const paused = await newSite();
    const archived = await newSite();
    await setSiteStatus(owner, paused.id, "paused");
    await setSiteArchived(owner, archived.id, true);
    expect(await run()).toEqual({ processed: 0, errors: [] });
    expect(await run(paused.id)).toEqual({ processed: 0, errors: [] });
    expect(requests).toEqual([]);
    // Paused after the run had already loaded its list.
    await applyOutcome(paused, { results: {}, active: new Set(), attempts: 1, now: clock });
    expect(await stateOf(paused.id)).toBeUndefined();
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
    expect((await sent()).filter((e) => e.type === "monitoring.reminder" && !e.ackedAt)).toHaveLength(1);
    answers[site.domain] = 200;
    later(5);
    await run();
    expect((await sent()).filter((e) => !e.ackedAt).map((e) => e.type)).toEqual(["monitoring.site_up"]);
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
    expect((await sent())[0]!.ackedAt).not.toBeNull();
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

  it("believes a mass failure when the control URLs answer", async () => {
    const list = [await newSite(), await newSite(), await newSite()];
    for (const s of list) answers[s.domain] = 500;
    // Any answer proves that the network works.
    answers["www.cloudflare.com"] = 403;
    await run();
    expect(await types()).toEqual(["site_down", "site_down", "site_down"]);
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
