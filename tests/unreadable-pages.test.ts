import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { MAX_DEPTH } from "@/core/html/load";
import { inPageThread, READ_LIMIT_MS } from "@/core/html/page-thread";
import { PageUnreadable } from "@/core/html/unreadable";
import type { FetchResult } from "@/core/http/safe-fetch";
import { wpObject } from "@/core/pages/findings";
import { findSitemap } from "@/core/sites/discovery";
import { findIcon } from "@/core/sites/icons";
import { updateModuleSettings } from "@/core/settings/service";
import { look } from "@/modules/links/preview";
import { visibleText } from "@/modules/monitoring/checks/visible-text";
import { monitoringDefaults } from "@/modules/monitoring/config";
import { NO_VALUES } from "@/modules/monitoring/contact/kinds";
import { runContacts } from "@/modules/monitoring/contact/run";
import { findContactInfo, getContactInfo, saveContactInfo } from "@/modules/monitoring/contact/service";
import { saveSnapshot } from "@/modules/monitoring/problems";
import { checkState, siteState } from "@/modules/monitoring/schema";
import { runUptime } from "@/modules/monitoring/uptime";
import { addSite } from "./helpers";
import { hourlyWorld } from "./hourly-helpers";

const deep = (n: number, inside = "") => `<html><body>${"<div>".repeat(n)}${inside}${"</div>".repeat(n)}</body></html>`;
const BOMB = deep(100_000, "info@example.com");
/** Never more than two tags inside each other in the text, but the parser opens every `font` again in the next paragraph. */
const HIDDEN_DEPTH = Array.from({ length: 2_000 }, (_, i) => `<p><font size=${i}></p>`).join("");
/** Every start of a comment is searched to the end of the page. */
const SLOW = "<!--".repeat(1_000_000);
const TOO_DEEP = "Couldn't read this page: its tags are nested too deeply";

const read = inPageThread<typeof visibleText>("visibleText");
const readObject = inPageThread<typeof wpObject>("wpObject");
const answer = (body: string, url = "https://a.test/"): FetchResult => ({ status: 200, url, headers: new Headers({ "content-type": "text/html" }), body });

describe("reading in a thread", () => {
  it("reads a page that is nested as deep as allowed, and refuses a deeper one", async () => {
    expect(await read(deep(MAX_DEPTH - 2, "here"))).toBe("here");
    await expect(read(deep(MAX_DEPTH - 1))).rejects.toThrow(TOO_DEEP);
    const started = performance.now();
    await expect(read(BOMB)).rejects.toThrow(PageUnreadable);
    await expect(read(HIDDEN_DEPTH)).rejects.toThrow(TOO_DEEP);
    expect(performance.now() - started).toBeLessThan(READ_LIMIT_MS);
  });
  it("doesn't take tags that people forget to close for depth", async () => {
    expect(await read("<ul>" + "<li>a".repeat(3_000) + "</ul>" + "<p>b".repeat(3_000) + "<br>".repeat(3_000))).toMatch(/^a+b+$/);
  });
  it("stops a page that takes too long, while we and the other pages go on", async () => {
    let ticks = 0;
    const clock = setInterval(() => ticks++, 50);
    const slow = expect(readObject(SLOW, "https://a.test/")).rejects.toThrow("longer than 5 seconds");
    const others = await Promise.all(Array.from({ length: 20 }, (_, i) => read(`<p>${i}</p>`)));
    expect(others.at(-1)).toBe("19");
    await slow;
    clearInterval(clock);
    expect(ticks).toBeGreaterThan(READ_LIMIT_MS / 50 / 3);
    expect(await read("<p>again</p>")).toBe("again");
  });
  it("survives a page that fills the memory", async () => {
    // Millions of nodes. A slow computer runs out of time first.
    await expect(read("<b>x</b>".repeat(650_000))).rejects.toThrow(/too much memory|longer than/);
    expect(await read("<p>fine</p>")).toBe("fine");
  });
  it("isn't held up by a robots.txt with nothing but empty lines", async () => {
    const started = performance.now();
    const get = async (url: string) => answer(url.endsWith("robots.txt") ? `${"\n".repeat(1_000_000)}  Sitemap: /map.xml` : url.endsWith("/map.xml") ? "<urlset>" : "", url);
    expect(await findSitemap("https://a.test", get)).toBe("https://a.test/map.xml");
    expect(performance.now() - started).toBeLessThan(2_000);
  });
  it("tells a mistake of ours from a bad page", async () => {
    const err = await inPageThread<typeof visibleText>("nothing")("").catch((e: Error) => e);
    expect(err).toMatchObject({ message: 'No page task "nothing"' });
    expect(err).not.toBeInstanceOf(PageUnreadable);
  });
});

describe("a page we can't read is not a problem of the site", () => {
  let w: Awaited<ReturnType<typeof hourlyWorld>>;
  let site: Awaited<ReturnType<typeof addSite>>;
  const signal = new AbortController().signal;
  beforeEach(async () => {
    w = await hourlyWorld();
    site = await addSite(w.owner, "one.example.com");
  });

  it("uptime: the site is up, the text and the errors are not judged, and the run says why", async () => {
    await updateModuleSettings(w.owner, "monitoring", { ...monitoringDefaults, retries: 0 });
    const run = (body: string) => runUptime({ workspaceId: w.ws.workspace.id, signal }, { get: async (url) => answer(body, url), resolve: async () => ["1.2.3.4"], retryDelayMs: 0, now: () => w.clock });
    const r = await run(deep(5_000, "There has been a critical error"));
    expect(r).toEqual({ processed: 1, errors: [{ siteId: site.id, message: `one.example.com: ${TOO_DEEP}` }] });
    expect((await db.select().from(siteState).where(eq(siteState.siteId, site.id)))[0]!.status).toBe("up");
    expect((await db.select().from(checkState).where(eq(checkState.siteId, site.id))).map((s) => s.check)).not.toContain("wp_error");
    expect(await w.events()).toEqual([]);
    // The same words on a page we can read.
    expect((await run("There has been a critical error")).errors).toEqual([]);
    expect(await w.types()).toHaveLength(1);
  });

  it("hourly: nothing changes, and what the headers say still counts", async () => {
    w.pages["/"] = BOMB;
    const said = async () => (await w.run(site.id)).errors.map((e) => e.message);
    expect(await said()).toContain(`one.example.com, noindex: ${TOO_DEEP}`);
    expect(await w.alerts()).not.toContain("check_failing:noindex");
    w.pages["/"] = { body: BOMB, headers: { "x-robots-tag": "noindex" } };
    await said();
    expect((await w.alerts()).filter((a) => a.endsWith(":noindex"))).toHaveLength(1);
    // It can't tell that this is over.
    w.pages["/"] = BOMB;
    await said();
    expect((await w.alerts()).filter((a) => a.endsWith(":noindex"))).toHaveLength(1);
  });

  it("contact info: the page keeps what it had, and the run names it", async () => {
    const pages: Record<string, string> = { "/": "info@example.com", "/a": "old@example.com", "/b": "info@example.com" };
    const get = async (url: string) => answer(pages[new URL(url).pathname]!, url);
    const run = () => runContacts({ workspaceId: w.ws.workspace.id, signal }, { get, now: () => w.clock, pauseMs: 0 });
    await db.transaction((tx) => saveSnapshot(tx, { id: site.id, workspaceId: w.ws.workspace.id }, "sitemap", w.clock, { data: { urls: Object.keys(pages).map((p) => `https://one.example.com${p}`) } }));
    await saveContactInfo(w.owner, site.id, { ...NO_VALUES, email: ["info@example.com"] });
    expect(await run()).toEqual({ processed: 1, errors: [] });
    pages["/a"] = BOMB;
    expect(await run()).toEqual({ processed: 1, errors: [{ siteId: site.id, message: `one.example.com, /a: ${TOO_DEEP}` }] });
    expect((await getContactInfo(w.owner, site.id)).seen).toMatchObject({ read: 3, wrongPages: 1 });
    await expect(findContactInfo("https://one.example.com/", async (url) => answer(BOMB, url))).rejects.toThrow("Write the values by hand");
  });

  it("links and icons: the link opens, and the icon is looked for in the usual place", async () => {
    expect(await look("https://a.test/", async (url) => answer(BOMB, url))).toEqual({ opens: "ok", note: TOO_DEEP, title: null, image: null });
    const asked: string[] = [];
    await findIcon(BOMB, "https://a.test/x", async (url) => { asked.push(url); return answer("", url); });
    expect(asked).toEqual(["https://a.test/favicon.ico"]);
  });
});
