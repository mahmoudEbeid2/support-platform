import { and, eq, isNull } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import type { FetchResult } from "@/core/http/safe-fetch";
import { inboxItems } from "@/core/inbox/schema";
import { saveRenewal } from "@/modules/monitoring/renewals";
import { createSite, setSiteStage, setSiteStatus } from "@/core/sites/service";
import { lifecycleOf } from "@/core/sites/constants";
import { getDashboard } from "@/modules/monitoring/dashboard";
import { baselines, incidents, siteState } from "@/modules/monitoring/schema";
import { getSiteSummary } from "@/modules/monitoring/site-summary";
import { getSitesList } from "@/modules/monitoring/sites-list";
import { runUptime } from "@/modules/monitoring/uptime";
import { syncAutoTickets } from "@/modules/tickets/auto";
import { tickets } from "@/modules/tickets/schema";
import { addSite, siteData, unique } from "./helpers";
import { DAY, hourlyWorld } from "./hourly-helpers";

let w: Awaited<ReturnType<typeof hourlyWorld>>;
let broken: Set<string>;
const HTML = `<html><body>${"<p>Hello</p>".repeat(100)}</body></html>`;
const uptime = () => runUptime({ workspaceId: w.ws.workspace.id, signal: new AbortController().signal }, {
  retryDelayMs: 0, now: () => w.clock, resolve: async () => ["1.2.3.4"],
  get: async (url: string): Promise<FetchResult> => ({ status: broken.has(new URL(url).hostname) ? 500 : 200, url, headers: new Headers(), body: HTML }),
});
const building = async (stage: "building" | "coming_soon" = "building") => createSite(w.owner, siteData(`${unique("b")}.com`), { stage });
const told = async () => (await db.select({ title: inboxItems.title }).from(inboxItems).where(eq(inboxItems.workspaceId, w.ws.workspace.id))).map((i) => i.title);
const open = async (siteId: string) => (await db.select().from(incidents).where(and(eq(incidents.siteId, siteId), isNull(incidents.resolvedAt)))).map((i) => i.kind);
const ticketCount = async () => {
  await syncAutoTickets(w.ws.workspace.id, w.clock);
  return db.$count(tickets, eq(tickets.workspaceId, w.ws.workspace.id));
};

beforeEach(async () => {
  w = await hourlyWorld();
  broken = new Set();
  // One broken site is not a mass failure.
  for (let i = 0; i < 2; i++) await addSite(w.owner, `${unique("n")}.com`);
});

describe("the lifecycle of a site", () => {
  it("is its stage, unless it is paused or archived", () => {
    const at = new Date();
    expect(lifecycleOf({ stage: "building", status: "active", archivedAt: null })).toBe("building");
    expect(lifecycleOf({ stage: "building", status: "paused", archivedAt: null })).toBe("paused");
    expect(lifecycleOf({ stage: "live", status: "paused", archivedAt: at })).toBe("archived");
  });

  it.each(["building", "coming_soon"] as const)("%s: a problem is on its own page, and nobody is told", async (stage) => {
    const site = await building(stage);
    broken.add(site.domain);
    await uptime();
    expect(await open(site.id)).toEqual(["http"]);
    expect(await db.select().from(events).where(eq(events.siteId, site.id)).orderBy(events.createdAt)).toMatchObject([{ type: "monitoring.site_down", quiet: true }]);
    expect(await told()).toEqual([]);
    expect(await db.$count(notifications, eq(notifications.workspaceId, w.ws.workspace.id))).toBe(0);
    expect(await ticketCount()).toBe(0);
    expect(await getSiteSummary(w.owner, site.id, w.clock)).toMatchObject({ status: stage, problems: [{ group: "down" }] });
    expect((await getSitesList(w.owner, w.clock)).sites.find((s) => s.id === site.id)).toMatchObject({ status: stage, problems: 0 });
    expect(await getDashboard(w.owner, w.clock)).toMatchObject({ problems: { open: [] }, health: { score: 100 }, glance: { total: 2 } });
    // Not even the daily reminder.
    w.later(1.1);
    await uptime();
    broken.clear();
    await uptime();
    expect(await told()).toEqual([]);
  });

  it("alerts about what is still broken after it goes live, and only then", async () => {
    const [site, fine] = [await building(), await building()];
    broken.add(site.domain).add(fine.domain);
    await uptime();
    broken.delete(fine.domain);
    for (const s of [site, fine]) await setSiteStage(w.owner, s.id, "live");
    expect(await open(site.id)).toEqual([]);
    expect((await db.select().from(siteState).where(eq(siteState.siteId, site.id)))[0]).toMatchObject({ downSince: null });
    w.clock = new Date(w.clock.getTime() + 300_000);
    await uptime();
    expect(await told()).toEqual([expect.stringMatching(/is down$/)]);
    expect((await told())[0]).toContain(site.domain);
    await uptime();
    expect(await told()).toHaveLength(1);
    // The ticket is news of its own.
    expect(await ticketCount()).toBe(1);
  });

  it("takes new baselines when it goes live, not when a paused site is resumed", async () => {
    const site = await building();
    const origin = `https://${site.domain}`;
    const publish = (pages: string[]) => { w.pages[`${origin}/wp-sitemap.xml`] = `<urlset>${pages.map((p) => `<url><loc>${origin}/${p}</loc></url>`).join("")}</urlset>`; };
    w.pages[`${origin}/about`] = w.pages[`${origin}/demo-1`] = w.pages[`${origin}/demo-2`] = "<html>Page</html>";
    publish(["demo-1", "demo-2", "about"]);
    await w.run(site.id);
    publish(["about"]);
    w.pages[`${origin}/demo-1`] = w.pages[`${origin}/demo-2`] = 404;
    w.later(1);
    await w.run(site.id);
    expect(await open(site.id)).toEqual(["sitemap_pages"]);
    expect(await told()).toEqual([]);

    await setSiteStage(w.owner, site.id, "live");
    expect(await db.$count(baselines, eq(baselines.siteId, site.id))).toBe(0);
    w.a = ["9.9.9.9"];
    await w.run(site.id);
    expect(await open(site.id)).toEqual([]);
    expect(await told()).toEqual([]);

    const kept = await db.select().from(baselines).where(eq(baselines.siteId, site.id));
    expect(kept.length).toBeGreaterThan(0);
    await setSiteStatus(w.owner, site.id, "paused");
    await setSiteStatus(w.owner, site.id, "active");
    expect(await db.select().from(baselines).where(eq(baselines.siteId, site.id))).toEqual(kept);
  });

  it("still alerts about renewals", async () => {
    const site = await building();
    await saveRenewal(w.owner, null, { kind: "hosting", name: "Plan", renewsAt: new Date(w.clock.getTime() + 5 * DAY).toISOString().slice(0, 10), cost: "", currency: "", ownerId: "", siteId: site.id, notes: "" });
    await w.run(site.id);
    expect(await told()).toEqual([expect.stringContaining("Plan")]);
    expect((await getDashboard(w.owner, w.clock)).problems.open).toHaveLength(1);
    expect((await getSitesList(w.owner, w.clock)).sites.find((x) => x.id === site.id)).toMatchObject({ status: "building", reason: "Renewal expires in 5 days" });
  });

  it("needs the right to change the site, and a site that isn't paused", async () => {
    const site = await building();
    const designer = await w.ws.add("designer");
    await expect(setSiteStage(designer.ctx, site.id, "live")).rejects.toThrow();
    await setSiteStatus(w.owner, site.id, "paused");
    await expect(setSiteStage(w.owner, site.id, "live")).rejects.toThrow("Resume the site first");
    await expect(setSiteStage(w.owner, site.id, "gone" as "live")).rejects.toThrow();
  });
});
