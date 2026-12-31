import { readFileSync } from "node:fs";
import { and, eq, isNull } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { loadCurrentUser } from "@/core/auth/context";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import { listJobs, runJobNow, setJobPaused } from "@/core/jobs/service";
import { listen, listening, stopListening } from "@/core/live/hub";
import { liveStream, type LiveSources } from "@/core/live/stream";
import type { CurrentUser } from "@/core/permissions/can";
import type { Discovery } from "@/core/sites/discovery";
import { importSites } from "@/core/sites/import";
import { enqueueOnboarding, getOnboarding, hideOnboarding, ONBOARD_JOB, onboardingNews, refreshSiteData, requeueOnboarding, retryPart, type Send } from "@/core/sites/onboarding/service";
import { runOnboarding, type OnboardDeps } from "@/core/sites/onboarding/run";
import { PART_KEYS, type PartStates } from "@/core/sites/onboarding/parts";
import { siteOnboarding, sites } from "@/core/sites/schema";
import { createSite, setSiteArchived, setSiteStage } from "@/core/sites/service";
import { runUptime, type UptimeDeps } from "@/modules/monitoring/uptime";
import { refreshDomains, type RefreshDeps } from "@/modules/monitoring/domain/refresh";
import { getContactInfo, saveContactInfo } from "@/modules/monitoring/contact/service";
import { onboardSteps } from "@/modules/monitoring/onboard";
import { baselines, contactProfiles, domainInfo, incidents, siteProviders, siteState, snapshots, sslInfo } from "@/modules/monitoring/schema";
import { vaultAccountSites } from "@/modules/vault/schema";
import { saveAccount } from "@/modules/vault/service";
import { addSite, siteData, unique } from "./helpers";
import { DAY, hourlyWorld } from "./hourly-helpers";

const tr = readFileSync(new URL("./fixtures/domain/tr.txt", import.meta.url), "utf8");
let w: Awaited<ReturnType<typeof hourlyWorld>>;
let whois: string[];
let whoisDown: boolean;
let uptime: UptimeDeps;
let domains: RefreshDeps;
let core: OnboardDeps & { discovered: string[] };

const HOME = `<html><head><title>Home</title></head><body>${"<p>Hello</p>".repeat(100)}<a href="mailto:info@example.com">Mail</a></body></html>`;
const found = (domain: string): Discovery => ({ at: new Date().toISOString(), reachable: true, httpStatus: 200, url: `https://${domain}/`, finalHost: domain, title: "Home", platform: "wordpress", hasWoocommerce: false, sitemapUrl: `https://${domain}/sitemap.xml`, domainExpiresAt: null, sslValidTo: null, warnings: [] });

beforeEach(async () => {
  w = await hourlyWorld();
  whois = [];
  whoisDown = false;
  w.pages["/"] = HOME;
  w.pages["/sitemap.xml"] = '<urlset><url><loc>/</loc></url><url><loc>/about</loc></url></urlset>';
  w.pages["/about"] = "ok";
  uptime = { get: w.deps.get, resolve: async () => ["1.1.1.1"], retryDelayMs: 0, now: () => w.clock };
  domains = {
    get: async (url) => { throw new Error(`Not in this test: ${url}`); },
    whois: async (_, domain) => { whois.push(domain); if (whoisDown) throw new Error("refused"); return tr; },
    delayMs: 0, now: () => w.clock, asn: async () => { throw new Error("no"); },
    records: { a: async () => [], aaaa: async () => [], mx: async () => ["1 aspmx.l.google.com"], ns: async () => ["ns1.hetzner.com"] },
  };
  core = { discovered: [], discover: async (domain) => { core.discovered.push(domain); return found(domain); }, icon: async () => true };
});

const signal = () => new AbortController().signal;
const steps = () => [{ key: "monitoring", onboard: onboardSteps({ uptime, hourly: w.deps, domains, get: w.deps.get }) }];
const run = (siteId: string, modules = steps()) => runOnboarding({ workspaceId: w.ws.workspace.id, siteId, signal: signal() }, modules, core);
const row = async (siteId: string) => (await db.select().from(siteOnboarding).where(eq(siteOnboarding.siteId, siteId)))[0]!;
const statuses = (parts: PartStates) => Object.fromEntries(Object.entries(parts).map(([k, v]) => [k, v.status]));
const all = (status: string) => Object.fromEntries(PART_KEYS.map((k) => [k, status]));
const newSite = (extra = {}) => addSite(w.owner, `${unique("o")}.com.tr`, extra);
const inbox = () => db.select().from(inboxItems).where(eq(inboxItems.workspaceId, w.ws.workspace.id));
const alerted = async () => [await db.$count(notifications, eq(notifications.workspaceId, w.ws.workspace.id)), (await inbox()).filter((i) => i.kind !== "site_ready").length];
const sender = () => {
  const sent: Parameters<Send>[] = [];
  const send: Send = async (...a) => { sent.push(a); return "id"; };
  return { sent, send };
};
const nothing: Send = async () => "id";

describe("asking for the data of a site", () => {
  it("is queued once the site is saved, one at a time for each site", async () => {
    const site = await newSite();
    expect(await row(site.id)).toMatchObject({ startedBy: w.owner.id, queuedAt: null, finishedAt: null });
    expect(statuses((await row(site.id)).parts)).toEqual(all("waiting"));
    const { sent, send } = sender();
    await enqueueOnboarding([site.id], send);
    expect(sent).toEqual([[ONBOARD_JOB, { workspaceId: site.workspaceId, siteId: site.id, triggeredBy: w.owner.id }, { singletonKey: `${site.workspaceId}:${site.id}`, priority: 10 }]]);
    expect((await row(site.id)).queuedAt).not.toBeNull();
  });

  it("also for an import, after the sites that someone waits for", async () => {
    const ids = await importSites(w.owner, JSON.stringify([{ domain: `${unique("i")}.com` }, { domain: `${unique("i")}.com` }]));
    const { sent, send } = sender();
    await enqueueOnboarding(ids, send);
    expect(sent.map(([, p, o]) => [p.siteId, o.priority]).sort()).toEqual(ids.map((id) => [id, 0]).sort());
  });

  it("also when a site goes live", async () => {
    const site = await createSite(w.owner, siteData(`${unique("b")}.com.tr`), { stage: "building" });
    await run(site.id);
    expect((await row(site.id)).finishedAt).not.toBeNull();
    await setSiteStage(w.owner, site.id, "coming_soon");
    expect((await row(site.id)).finishedAt).not.toBeNull();
    await setSiteStage(w.owner, site.id, "live");
    expect(await row(site.id)).toMatchObject({ finishedAt: null, queuedAt: null });
    expect(statuses((await row(site.id)).parts)).toEqual(all("waiting"));
  });

  it("is picked up by the worker when it couldn't be queued", async () => {
    const site = await newSite();
    const { sent, send } = sender();
    const mine = () => sent.filter(([, p]) => p.siteId === site.id).length;
    await requeueOnboarding(send);
    expect(mine()).toBe(0);
    await requeueOnboarding(send, new Date(Date.now() + 60_000));
    expect(mine()).toBe(1);
    await requeueOnboarding(send, new Date(Date.now() + 120_000));
    expect(mine()).toBe(1);
  });

  it("is a job without a schedule: it can't be started or paused by hand", async () => {
    const job = (await listJobs(w.owner)).find((j) => j.key === ONBOARD_JOB)!;
    expect(job.cron).toBeUndefined();
    await expect(runJobNow(w.owner, ONBOARD_JOB)).rejects.toThrow("starts by itself");
    await expect(setJobPaused(w.owner, ONBOARD_JOB, true)).rejects.toThrow("no schedule");
  });
});

describe("getting the data", () => {
  it("fills everything at once", async () => {
    const account = await saveAccount(w.owner, null, { kind: "hosting", name: "Hetzner", provider: "Hetzner", loginUrl: null, username: "ops@example.com", password: "fake-password-123", ownerId: null });
    const site = await newSite();
    expect(await run(site.id)).toEqual({ processed: 7, errors: [] });
    const [s] = await db.select().from(sites).where(eq(sites.id, site.id));
    expect(s).toMatchObject({ platform: "wordpress", sitemapUrl: `https://${site.domain}/sitemap.xml`, discovery: { title: "Home" } });
    const one = async <T>(q: Promise<T[]>) => (await q)[0];
    expect(await one(db.select().from(siteState).where(eq(siteState.siteId, site.id)))).toMatchObject({ status: "up", lastCheckedAt: w.clock });
    expect((await one(db.select().from(domainInfo).where(eq(domainInfo.siteId, site.id))))!.expiresAt).toBeInstanceOf(Date);
    expect(await one(db.select().from(siteProviders).where(eq(siteProviders.siteId, site.id)))).toMatchObject({ emailProvider: "Google Workspace", registrar: "METU (ODTÜ)" });
    expect((await one(db.select().from(sslInfo).where(eq(sslInfo.siteId, site.id))))!.validTo).toBeInstanceOf(Date);
    expect((await db.select({ kind: baselines.kind }).from(baselines).where(eq(baselines.siteId, site.id))).map((b) => b.kind).sort()).toEqual(["dns", "sitemap"]);
    expect((await db.select({ kind: snapshots.kind }).from(snapshots).where(eq(snapshots.siteId, site.id))).map((b) => b.kind)).toEqual(expect.arrayContaining(["dns", "sitemap", "noindex"]));
    expect(await alerted()).toEqual([0, 0]);
    expect(await getOnboarding(w.owner, site.id)).toBeNull();
    expect(await inbox()).toMatchObject([{ userId: w.owner.id, kind: "site_ready", title: "Site data ready", siteId: site.id, href: `/sites/${site.id}` }]);
    // The DNS is at Google in the answer of the registry, so nothing is at Hetzner.
    expect(await db.$count(vaultAccountSites, eq(vaultAccountSites.accountId, account))).toBe(0);
  });

  it.each([["the registry", 60, 0], ["the DNS", 0, 60]])("gets the same name servers and accounts when %s is slow", async (_, registry, dns) => {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const { whois: ask, records } = domains;
    domains = { ...domains, whois: async (...a) => { await wait(registry); return ask(...a); }, records: { ...records, ns: async (d) => { await wait(dns); return records.ns(d); } } };
    const account = await saveAccount(w.owner, null, { kind: "hosting", name: "Hetzner", provider: "Hetzner", loginUrl: null, username: "ops@example.com", password: "fake-password-123", ownerId: null });
    const site = await newSite();
    await run(site.id);
    expect((await db.select().from(siteProviders).where(eq(siteProviders.siteId, site.id)))[0]!.dnsProvider).not.toBe("Hetzner");
    expect(await db.$count(vaultAccountSites, eq(vaultAccountSites.accountId, account))).toBe(0);
  });

  it("links the account of a provider it found", async () => {
    await saveAccount(w.owner, null, { kind: "email", name: "Google", provider: "Google Workspace", loginUrl: null, username: "ops@example.com", password: "fake-password-123", ownerId: null });
    const site = await newSite();
    await run(site.id);
    expect(await db.select({ role: vaultAccountSites.role, confirmed: vaultAccountSites.confirmed }).from(vaultAccountSites).where(eq(vaultAccountSites.siteId, site.id))).toEqual([{ role: "email_hosting", confirmed: false }]);
  });

  it("keeps what people wrote, and doesn't look twice at what was just found", async () => {
    const mine = await newSite({ platform: "other", sitemapUrl: null });
    await run(mine.id);
    expect((await db.select().from(sites).where(eq(sites.id, mine.id)))[0]!.platform).toBe("other");
    const domain = `${unique("d")}.com.tr`;
    const known = await createSite(w.owner, siteData(domain), { discovery: found(domain) });
    await run(known.id);
    expect(core.discovered).toEqual([mine.domain]);
  });

  it("goes on when one part fails, says why, and tries that one again", async () => {
    whoisDown = true;
    const site = await newSite();
    const result = await run(site.id);
    expect(result).toMatchObject({ processed: 6, errors: [{ siteId: site.id }] });
    expect(statuses((await row(site.id)).parts)).toEqual({ ...all("done"), domain: "failed" });
    const view = (await getOnboarding(w.owner, site.id))!;
    expect(view).toMatchObject({ running: false, canRetry: true });
    expect(view.parts.find((p) => p.key === "domain")!.error).toBe("refused");
    expect((await inbox())[0]!.body).toContain("Domain & registrar");

    await expect(retryPart(w.owner, site.id, "ssl", nothing)).rejects.toThrow("nothing to try");
    whoisDown = false;
    const before = w.requests.length;
    await retryPart(w.owner, site.id, "domain", nothing);
    expect((await getOnboarding(w.owner, site.id))!.running).toBe(true);
    expect(await run(site.id)).toEqual({ processed: 1, errors: [] });
    // Only that part.
    expect(w.requests).toHaveLength(before);
    expect(await getOnboarding(w.owner, site.id)).toBeNull();
    // They heard it once.
    expect(await inbox()).toHaveLength(1);
  });

  it("says that a dead site has no pages to read, and a broken sitemap", async () => {
    w.pages["/"] = 500;
    const dead = await newSite();
    await run(dead.id);
    const { parts } = await row(dead.id);
    expect(statuses(parts)).toMatchObject({ site: "done", domain: "done", ssl: "done", content: "failed", contact: "failed" });
    expect(parts.content!.error).toContain("doesn't answer us now");
    w.pages["/"] = HOME;
    w.pages["/sitemap.xml"] = "not xml";
    const broken = await newSite();
    await run(broken.id);
    expect((await row(broken.id)).parts.content).toMatchObject({ status: "failed", error: expect.stringContaining("is not a sitemap") });
  });

  it("can hide what never works", async () => {
    whoisDown = true;
    const site = await newSite();
    await expect(hideOnboarding(w.owner, site.id)).rejects.toThrow("finished");
    await run(site.id);
    await hideOnboarding(w.owner, site.id);
    expect(await getOnboarding(w.owner, site.id)).toBeNull();
  });

  it("changes nothing when it runs twice, and does everything again when someone asks", async () => {
    const site = await newSite();
    await run(site.id);
    const facts = async () => [await db.$count(baselines, eq(baselines.siteId, site.id)), await db.$count(incidents, eq(incidents.siteId, site.id)), await db.$count(events, eq(events.siteId, site.id)), (await db.select().from(baselines).where(eq(baselines.siteId, site.id))).map((b) => JSON.stringify(b.data)).sort()];
    const first = await facts();
    expect(await run(site.id)).toEqual({ processed: 0, errors: [] });
    expect(whois).toHaveLength(1);

    await refreshSiteData(w.owner, site.id, nothing);
    await expect(refreshSiteData(w.owner, site.id, nothing)).rejects.toThrow("already");
    expect(await run(site.id)).toMatchObject({ processed: 7, errors: [] });
    expect(await facts()).toEqual(first);
    // The registry was asked a moment ago.
    expect(whois).toHaveLength(1);
    w.later(1);
    await refreshSiteData(w.owner, site.id, nothing);
    await run(site.id);
    expect(whois).toHaveLength(2);
  });

  it("asks a registry once for two sites on one domain", async () => {
    const site = await newSite();
    const shop = await addSite(w.owner, `shop.${site.domain}`);
    await run(site.id);
    await run(shop.id);
    expect(whois).toEqual([site.domain]);
    expect((await db.select().from(domainInfo).where(eq(domainInfo.siteId, shop.id)))[0]!.expiresAt).toBeInstanceOf(Date);
  });

  it("goes on after a restart in the middle", async () => {
    const site = await newSite();
    const stop = new AbortController();
    const slow = [{ key: "monitoring", onboard: { ssl: async () => void setTimeout(() => stop.abort(new Error("Worker stopped")), 20), domain: () => new Promise(() => {}) } }];
    await expect(runOnboarding({ workspaceId: site.workspaceId, siteId: site.id, signal: stop.signal }, slow, core)).rejects.toThrow("Worker stopped");
    expect((await row(site.id)).parts).toMatchObject({ ssl: { status: "done" }, domain: { status: "running" } });
    await run(site.id);
    expect(statuses((await row(site.id)).parts)).toEqual(all("done"));
  });

  it("stops for an archived site", async () => {
    const site = await newSite();
    await setSiteArchived(w.owner, site.id, true);
    await run(site.id);
    expect((await row(site.id)).finishedAt).not.toBeNull();
    expect([core.discovered, await inbox()]).toEqual([[], []]);
  });

  it("gives one message for a whole import", async () => {
    const ids = await importSites(w.owner, JSON.stringify([1, 2, 3].map(() => ({ domain: `${unique("i")}.com.tr` }))));
    await run(ids[0]!);
    expect(await inbox()).toEqual([]);
    await Promise.all([run(ids[1]!), run(ids[2]!)]);
    expect(await inbox()).toMatchObject([{ title: "Data ready for 3 sites", body: "3 imported sites", href: "/sites", siteId: null }]);
  });
});

describe("no alerts", () => {
  const normalUptime = () => runUptime({ workspaceId: w.ws.workspace.id, signal: signal() }, uptime);
  const types = async (siteId: string) => (await db.select({ type: events.type, quiet: events.quiet }).from(events).where(eq(events.siteId, siteId)).orderBy(events.createdAt));

  it("shows a site that is down at once, and the next normal check alerts", async () => {
    // One broken site among others is not our own network.
    for (let i = 0; i < 2; i++) await addSite(w.owner, `${unique("n")}.com`);
    const site = await newSite();
    w.pages[`https://${site.domain}/`] = 500;
    await run(site.id);
    expect((await db.select().from(siteState).where(eq(siteState.siteId, site.id)))[0]).toMatchObject({ status: "down", downSince: null });
    expect(await types(site.id)).toEqual([]);
    expect(await db.$count(incidents, eq(incidents.siteId, site.id))).toBe(0);
    await normalUptime();
    expect(await types(site.id)).toEqual([{ type: "monitoring.site_down", quiet: false }]);
    // Fresh data doesn't end the problem behind everyone's back, the next check does.
    w.pages[`https://${site.domain}/`] = HOME;
    await refreshSiteData(w.owner, site.id, nothing);
    await run(site.id);
    expect(await db.$count(incidents, and(eq(incidents.siteId, site.id), isNull(incidents.resolvedAt)))).toBe(1);
    await normalUptime();
    expect((await types(site.id)).map((e) => e.type)).toEqual(expect.arrayContaining(["monitoring.site_up"]));
  });

  it("leaves expiry dates, certificates and hidden sites to the next normal run", async () => {
    w.cert = { validFrom: new Date("2026-01-01"), validTo: new Date(w.clock.getTime() + 5 * DAY), issuer: "Test CA", invalid: null };
    w.pages["/robots.txt"] = "User-agent: *\nDisallow: /";
    w.pages["/about"] = 404;
    const site = await newSite();
    await run(site.id);
    expect(await types(site.id)).toEqual([]);
    expect(await db.$count(incidents, eq(incidents.siteId, site.id))).toBe(0);
    await w.run(site.id);
    const now = await types(site.id);
    expect(now.length).toBeGreaterThanOrEqual(3);
    expect(now.every((e) => !e.quiet)).toBe(true);
    expect((await w.alerts()).sort()).toEqual(expect.arrayContaining(["expiry_urgent:ssl"]));
    expect((await db.select({ kind: incidents.kind }).from(incidents).where(eq(incidents.siteId, site.id))).map((i) => i.kind)).toEqual(expect.arrayContaining(["noindex", "sitemap_pages"]));
  });

  it("a page that is lost before a refresh is still told", async () => {
    const site = await newSite();
    await run(site.id);
    w.pages["/sitemap.xml"] = "<urlset><url><loc>/</loc></url></urlset>";
    w.pages["/about"] = 404;
    await refreshSiteData(w.owner, site.id, nothing);
    await run(site.id);
    expect(await types(site.id)).toEqual([]);
    await w.run(site.id);
    expect((await types(site.id)).length).toBe(1);
  });

  it("a provider that changed is in the history, and nobody is told", async () => {
    const site = await newSite();
    await run(site.id);
    domains.records.mx = async () => ["10 mx.yandex.net"];
    await refreshSiteData(w.owner, site.id, nothing);
    await run(site.id);
    expect(await types(site.id)).toEqual([{ type: "monitoring.email_provider_changed", quiet: true }]);
    expect(await alerted()).toEqual([0, 0]);
    // A normal lookup of such a change does tell.
    domains.records.mx = async () => ["1 aspmx.l.google.com"];
    w.later(1);
    await refreshDomains({ workspaceId: site.workspaceId, siteId: site.id, signal: signal() }, domains);
    expect((await types(site.id)).filter((e) => !e.quiet)).toHaveLength(1);
  });
});

describe("contact info", () => {
  it("is suggested and doesn't count until someone saves it", async () => {
    const site = await newSite();
    await run(site.id);
    expect(await getContactInfo(w.owner, site.id)).toMatchObject({ set: false, suggested: { email: ["info@example.com"] }, values: { email: [] } });
    await saveContactInfo(w.owner, site.id, { email: ["hello@example.com"], phone: [], whatsapp: [], address: [], social: [] });
    await refreshSiteData(w.owner, site.id, nothing);
    await run(site.id);
    expect(await getContactInfo(w.owner, site.id)).toMatchObject({ set: true, suggested: null, values: { email: ["hello@example.com"] } });
    expect((await db.select().from(contactProfiles).where(eq(contactProfiles.siteId, site.id)))[0]!.suggested).toBeNull();
  });
});

describe("who sees it", () => {
  afterAll(stopListening);
  it("comes live to the team, and not to clients", async () => {
    listen(() => {});
    await listening();
    const site = await newSite();
    const client = (await w.ws.add("client")).ctx;
    expect(await getOnboarding(client, site.id)).toBeNull();
    expect(onboardingNews(client, { w: site.workspaceId, t: "onboarding", site: site.id })).toBeNull();
    await expect(refreshSiteData(client, site.id, nothing)).rejects.toThrow();
    await expect(retryPart(client, site.id, "ssl", nothing)).rejects.toThrow();

    const sources: LiveSources = { isTeam: () => false, cursor: async () => 0, changes: async () => ({ cursor: 0, events: [], reset: false }), unread: async () => ({}), about: (u, s) => (s.t === "onboarding" ? onboardingNews(u, s) : null) };
    const hear = (user: CurrentUser) => {
      const abort = new AbortController();
      const reader = liveStream({ load: () => loadCurrentUser(user.id), first: user, after: null, sources, signal: abort.signal }).getReader();
      const got: string[] = [];
      const over = (async () => {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          got.push(...new TextDecoder().decode(value).split("\n\n").filter((t) => t.startsWith("event: onboarding")));
        }
      })();
      return { got, end: async () => { abort.abort(); await over; } };
    };
    const [team, outside] = [hear(w.owner), hear(client)];
    await run(site.id);
    // Each part when it starts and when it ends, and the end of all.
    for (let i = 0; i < 100 && team.got.length < 15; i++) await new Promise((r) => setTimeout(r, 20));
    await Promise.all([team.end(), outside.end()]);
    expect(team.got).toHaveLength(15);
    expect(team.got[0]).toBe(`event: onboarding\ndata: ${JSON.stringify({ siteId: site.id })}`);
    expect(outside.got).toEqual([]);
  });
});
