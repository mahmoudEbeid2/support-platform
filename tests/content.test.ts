import { gzipSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { saveClient } from "@/core/clients/service";
import { db } from "@/core/db/client";
import { listOpenEvents } from "@/core/events/inbox";
import { unzip } from "@/core/http/safe-fetch";
import type { PageFinding } from "@/core/pages/findings";
import { sites } from "@/core/sites/schema";
import { SETTING_KEYS } from "@/modules/monitoring/checks/meta";
import { getSiteContent } from "@/modules/monitoring/content";
import { metaHides } from "@/modules/monitoring/hourly/meta-robots";
import { headerHides, robotsBlocksAll } from "@/modules/monitoring/hourly/noindex";
import { nextSample, pageKey, readSitemap, type SitemapData } from "@/modules/monitoring/hourly/sitemap";
import { findDrops } from "@/modules/monitoring/hourly/woo";
import { getProblem } from "@/modules/monitoring/problem-page";
import { baselines, incidents } from "@/modules/monitoring/schema";
import { acceptChange, listMonitoring, saveSiteChecks, type SiteChecksInput } from "@/modules/monitoring/service";
import { addSite, reload, setupWorkspace, unique } from "./helpers";
import { hourlyWorld } from "./hourly-helpers";

let w: Awaited<ReturnType<typeof hourlyWorld>>;
beforeEach(async () => {
  w = await hourlyWorld();
});

const urlset = (urls: string[]) => `<?xml version="1.0"?><urlset xmlns="x">${urls.map((u) => `<url><loc>${u}</loc></url>`).join("")}</urlset>`;
const index = (urls: string[]) => `<sitemapindex>${urls.map((u) => `<sitemap><loc>${u}</loc></sitemap>`).join("")}</sitemapindex>`;
const open = async (siteId: string) =>
  (await db.select().from(incidents).where(eq(incidents.siteId, siteId))).filter((i) => !i.resolvedAt).map((i) => i.kind);
const base = async (siteId: string) => (await db.select().from(baselines).where(eq(baselines.siteId, siteId))).filter((b) => b.kind !== "dns")[0];

describe("reading a sitemap", () => {
  const read = (url: string) =>
    readSitemap(url, async (u) => {
      const found = w.pages[u];
      const status = typeof found === "number" ? found : found ? 200 : 404;
      return { status, url: u, headers: new Headers(), body: typeof found === "string" ? found : "" };
    }, { signal: new AbortController().signal, retryMs: 0 }).then((m) => [...m.values()]);

  it("follows nested indexes, and stops at loops and too much depth", async () => {
    w.pages = {
      "https://a.test/i.xml": index(["https://a.test/1.xml", "https://a.test/i2.xml", "https://a.test/i.xml"]),
      "https://a.test/1.xml": urlset(["https://a.test/one/", "https://a.test/one"]),
      "https://a.test/i2.xml": index(["https://a.test/i3.xml"]),
      "https://a.test/i3.xml": index(["https://a.test/3.xml"]),
      "https://a.test/3.xml": urlset(["https://a.test/two"]),
    };
    expect(await read("https://a.test/i.xml")).toEqual(["https://a.test/one", "https://a.test/two"]);
  });

  it("reads CDATA and entities, and ignores images and comments", async () => {
    w.pages["https://a.test/s.xml"] =
      '<urlset><url><loc> <![CDATA[https://a.test/a?x=1&y=2]]> </loc><image:image><image:loc>https://a.test/i.png</image:loc></image:image></url><!-- <url><loc>https://a.test/old</loc></url> --><url><loc>https://a.test/b?x=1&amp;y=2#top</loc></url></urlset>';
    expect(await read("https://a.test/s.xml")).toEqual(["https://a.test/a?x=1&y=2", "https://a.test/b?x=1&y=2"]);
  });

  it.each([
    ["HTML instead of XML", "<html>Hello</html>", "is not a sitemap"],
    ["a cut file", "<urlset><url><loc>https://a.test/x</loc></url>", "broken XML"],
    ["no pages", "<urlset></urlset>", "is empty"],
    ["an error", 500, "HTTP 500"],
    ["a missing child", index(["https://a.test/none.xml"]), "none.xml returned HTTP 404"],
  ])("rejects %s", async (_, page, message) => {
    w.pages["https://a.test/s.xml"] = page;
    await expect(read("https://a.test/s.xml")).rejects.toThrow(message);
  });

  it("knows two spellings of one page", () => {
    expect(pageKey("http://a.test/%d8%a7/")).toBe(pageKey("https://A.test/%D8%A7"));
    expect(pageKey("https://a.test/?p=1")).not.toBe(pageKey("https://a.test/?p=2"));
  });

  it("opens .gz files, within the limit", () => {
    const xml = Buffer.from(urlset(["https://a.test/x"]));
    expect(unzip(gzipSync(xml), 10_000)).toEqual(xml);
    const bomb = gzipSync(Buffer.alloc(1_000_000));
    expect(unzip(bomb, 10_000)).toBe(bomb);
  });
});

describe("disappeared pages", () => {
  let site: Awaited<ReturnType<typeof addSite>>;
  let origin: string;
  const names = (n: number, from = 0) => Array.from({ length: n }, (_, i) => `p${i + from}`);
  const works = () => 200;
  /** These are in the sitemap and work. The others answer 404. A page that a test set itself stays as it is. */
  const publish = (list: string[]) => {
    for (const [path, reply] of Object.entries(w.pages)) if (reply === works) delete w.pages[path];
    for (const p of list) w.pages[`/${p}`] ??= works;
    w.pages["/wp-sitemap.xml"] = urlset(list.map((p) => `${origin}/${p}`));
  };
  beforeEach(async () => {
    const domain = `${unique("s")}.com`;
    origin = `https://${domain}`;
    site = await addSite(w.owner, domain);
    publish(names(20));
    await w.run();
  });

  it("finds the sitemap by itself, and takes the first pages as normal", async () => {
    const [row] = await db.select().from(sites).where(eq(sites.id, site.id));
    expect(row!.sitemapUrl).toBe(`${origin}/wp-sitemap.xml`);
    expect(await base(site.id)).toMatchObject({ kind: "sitemap", setBy: null });
    expect(await w.alerts()).toEqual([]);
    expect((await listMonitoring(w.owner)).sites[0]).toMatchObject({ pages: 20, products: null });
  });

  it("prefers the sitemap in robots.txt", async () => {
    const other = await addSite(w.owner, `${unique("r")}.com`);
    w.pages["/robots.txt"] = `Sitemap: https://${other.domain}/special.xml`;
    w.pages["/special.xml"] = urlset([`https://${other.domain}/x`]);
    await w.run(other.id);
    expect((await getSiteContent(w.owner, other.id)).sitemap).toMatchObject({ url: `https://${other.domain}/special.xml`, seen: { count: 1 } });
  });

  it("sends one alert with the URL that is gone, and one more for the next", async () => {
    publish(names(19));
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_failing:sitemap_pages"]);
    const [first] = await w.rendered();
    expect(first!.lines).toEqual([
      "Check: Pages — 1 page disappeared from the sitemap and is not found", expect.stringMatching(/^Since/),
    ]);
    expect(first!.pages).toEqual({ shown: [{ name: "/p19", url: `${origin}/p19`, open: `${origin}/p19`, edit: undefined, note: "found HTTP 404" }] });
    expect(first!.actions[1]!.href).toMatch(/#sitemap$/);

    w.pages["/p18"] = 410;
    publish(names(18));
    await w.run();
    await w.run();
    const all = await w.rendered();
    expect(all).toHaveLength(2);
    expect(all[1]!.lines[0]).toBe("Check: Pages — 2 pages disappeared from the sitemap and are not found");
    // The new one first.
    expect(all[1]!.pages!.shown.map((p) => `${p.name} ${p.note}`)).toEqual(["/p18 found HTTP 410", "/p19 found HTTP 404"]);

    // In the sitemap again, but the page still fails: nothing new.
    publish(names(19));
    await w.run();
    expect(await w.alerts()).toHaveLength(2);
    // Both are back: one in the sitemap, one only as a page.
    w.pages["/p18"] = 200;
    w.pages["/p19"] = 200;
    await w.run();
    expect(await w.alerts()).toEqual(["check_failing:sitemap_pages", "check_failing:sitemap_pages", "check_recovered:sitemap_pages"]);
    expect(await open(site.id)).toEqual([]);
  });

  it("doesn't mind pages that still work, new pages, or another spelling", async () => {
    w.pages["/p19"] = 200;
    // This one doesn't support HEAD.
    w.pages["/p18"] = (o) => (o.method === "HEAD" ? 405 : 200);
    w.pages["/p17"] = (o) => (o.method === "HEAD" ? 404 : 200);
    publish(["p0/", ...names(16, 1), "new"]);
    await w.run();
    expect(await w.alerts()).toEqual([]);
    const urls = ((await base(site.id))!.data as unknown as SitemapData).urls;
    expect(urls).toHaveLength(18);
    expect(urls).toContain(`${origin}/new`);
    w.requests = [];
    await w.run();
    expect(w.requests.filter((r) => /\/p1[789]$/.test(r))).toEqual([]);
  });

  it("gives no verdict on a page that answers 403 or 500, and asks again", async () => {
    w.pages["/p19"] = 403;
    w.pages["/p18"] = 500;
    publish(names(18));
    await w.run();
    expect(await w.alerts()).toEqual([]);
    w.pages["/p18"] = 404;
    await w.run();
    expect((await w.events())[0]!.payload.pages).toEqual([{ url: `${origin}/p18`, found: "HTTP 404" }]);
  });

  it("sends one urgent alert when many pages disappear, and checks at most 50", async () => {
    publish(names(400));
    await w.run();
    w.requests = [];
    publish(names(100));
    await w.run();
    expect(new Set(w.requests.filter((r) => /\/p[1-3]\d\d$/.test(r)).map((r) => r.split(" ")[1])).size).toBe(50);
    await w.run();
    await w.run();
    const all = await w.events();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ severity: "critical", payload: { cause: "many pages disappeared: 300 of 400 left the sitemap (50 checked, not found)" } });
    expect(all[0]!.payload).toMatchObject({ pagesTotal: 300, pages: Array(5).fill({ found: "HTTP 404" }) });
    const [message] = await w.rendered();
    expect(message!.pages!.more).toEqual({ count: 295, href: expect.stringContaining(`/sites/${site.id}/problems/`) });
    const [row] = await db.select().from(incidents).where(eq(incidents.siteId, site.id));
    expect(row!.findings).toMatchObject({ total: 300 });
    const page = await getProblem(w.owner, site.id, row!.id);
    expect([page.pages.length, page.total, page.title]).toEqual([300, 300, "Pages are missing"]);
    expect((await getSiteContent(w.owner, site.id)).sitemap.seen).toMatchObject({ count: 100, missingCount: 300 });
  });

  it("stays quiet when many pages only left the sitemap", async () => {
    publish(names(200));
    for (const p of names(200)) w.pages[`/${p}`] = 200;
    await w.run();
    publish(names(20));
    for (let i = 0; i < 5; i++) await w.run();
    expect(await w.alerts()).toEqual([]);
    expect(((await base(site.id))!.data as unknown as SitemapData).urls).toHaveLength(20);
  });

  it.each([["an error", 500], ["broken XML", "<urlset><url>"], ["no pages", "<urlset></urlset>"], ["another page", "<html></html>"]])(
    "reports only the sitemap when it gives %s", async (_, page) => {
      w.pages["/wp-sitemap.xml"] = page;
      await w.run();
      await w.run();
      expect(await w.alerts()).toEqual(["check_failing:sitemap_broken"]);
      expect(((await base(site.id))!.data as unknown as SitemapData).urls).toHaveLength(20);
      expect((await getSiteContent(w.owner, site.id)).sitemap).toMatchObject({ broken: expect.stringContaining("broken"), seen: { count: 20, missingCount: 0 } });
      publish(names(20));
      await w.run();
      expect(await w.alerts()).toEqual(["check_failing:sitemap_broken", "check_recovered:sitemap_broken"]);
    },
  );

  it("doesn't judge the content of a site that is down or blocks us", async () => {
    for (const home of [503, 403]) {
      w.pages = { "/": home };
      await w.run();
    }
    expect(await w.alerts()).toEqual([]);
  });

  it("Intentional change makes the current pages normal", async () => {
    publish(names(10));
    await w.run();
    await acceptChange(w.owner, site.id, "sitemap");
    expect(await open(site.id)).toEqual([]);
    expect(await listOpenEvents(w.owner, "monitoring")).toEqual([]);
    const row = (await base(site.id))!;
    expect(row).toMatchObject({ setBy: w.owner.id, data: { domain: site.domain } });
    expect(Object.keys(row.data)).not.toContain("missing");
    expect((row.data as unknown as SitemapData).urls).toHaveLength(10);
    expect((await getSiteContent(w.owner, site.id)).sitemap).toMatchObject({ changed: false, seen: { missingCount: 0, missing: [] } });
    await w.run();
    expect(await w.alerts()).toHaveLength(1);
    const log = await db.select().from(activityLog).where(eq(activityLog.targetId, site.id)).orderBy(activityLog.createdAt);
    expect(log.find((l) => l.action === "monitoring.accept_change")).toMatchObject({ data: { kind: "sitemap" } });
  });

  /** The pages of each alert. */
  const reported = async () => (await w.events()).map((e) => ((e.payload.pages ?? []) as PageFinding[]).map((x) => `${x.url} (${x.found})`));

  it("finds a listed page that fails, sends one alert, and closes it when it works", async () => {
    w.pages["/p7"] = 404;
    await w.run();
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_failing:sitemap_pages"]);
    expect((await w.events())[0]!.payload).toMatchObject({ cause: "1 page in the sitemap is not found", pages: [{ url: `${origin}/p7`, found: "HTTP 404" }] });
    expect((await getSiteContent(w.owner, site.id)).sitemap.seen?.missing).toEqual([{ url: `${origin}/p7`, status: 404, listed: true }]);
    // It leaves the sitemap too. That was already reported.
    publish(names(20).filter((p) => p !== "p7"));
    await w.run();
    expect(await w.alerts()).toHaveLength(1);
    w.pages["/p7"] = 200;
    await w.run();
    expect(await w.alerts()).toEqual(["check_failing:sitemap_pages", "check_recovered:sitemap_pages"]);
  });

  it("asks for 20 listed pages a run, in turn, until it had them all", async () => {
    publish(names(50));
    const asked: string[][] = [];
    for (let i = 0; i < 3; i++) {
      w.requests = [];
      await w.run();
      asked.push(w.requests.filter((r) => /\/p\d+$/.test(r)));
    }
    expect(asked.map((a) => a.length)).toEqual([20, 20, 20]);
    expect(new Set(asked.flat()).size).toBe(50);
    const all = Object.fromEntries(SETTING_KEYS.map((k) => [k, { enabled: true }])) as SiteChecksInput;
    for (const n of [5, 0]) {
      await saveSiteChecks(w.owner, site.id, { ...all, sitemap: { enabled: true, config: { sitemapSample: String(n) } } });
      w.requests = [];
      await w.run();
      expect(w.requests.filter((r) => /\/p\d+$/.test(r))).toHaveLength(n);
    }
  });

  it("puts many listed pages that fail in one urgent alert, not one an hour", async () => {
    publish(names(200));
    await w.run();
    for (const p of names(200)) w.pages[`/${p}`] = 404;
    for (let i = 0; i < 4; i++) await w.run();
    const all = await w.events();
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ severity: "critical", payload: { cause: "many pages are not found: 20 of 200 so far, 20 of them still in the sitemap" } });
    expect((await getSiteContent(w.owner, site.id)).sitemap.seen?.missingCount).toBe(80);
    for (const p of names(200)) w.pages[`/${p}`] = 200;
    for (let i = 0; i < 3; i++) await w.run();
    expect(await w.alerts()).toEqual(["check_critical:sitemap_pages", "check_recovered:sitemap_pages"]);
  });

  it("reports listed and disappeared pages together", async () => {
    w.pages["/p3"] = 410;
    publish(names(19));
    await w.run();
    expect((await w.events())[0]!.payload.cause).toBe("2 pages are not found: 1 disappeared from the sitemap, 1 still in it");
    expect(await reported()).toEqual([[`${origin}/p19 (HTTP 404)`, `${origin}/p3 (HTTP 410)`]]);
  });

  it("gives no verdict on listed pages that answer 403 or 500", async () => {
    w.pages["/p1"] = 403;
    w.pages["/p2"] = 500;
    await w.run();
    expect(await w.alerts()).toEqual([]);
  });

  it("ignores a listed page after Intentional change, until it works and fails again", async () => {
    w.pages["/p7"] = 404;
    await w.run();
    await acceptChange(w.owner, site.id, "sitemap");
    await w.run();
    await w.run();
    expect(await w.alerts()).toHaveLength(1);
    expect(await open(site.id)).toEqual([]);
    w.pages["/p7"] = 200;
    await w.run();
    w.pages["/p7"] = 404;
    await w.run();
    expect(await reported()).toEqual([[`${origin}/p7 (HTTP 404)`], [`${origin}/p7 (HTTP 404)`]]);
  });

  it("goes on after the cursor, also when that page is gone", () => {
    expect(nextSample(["c", "a", "b"], undefined, 2)).toEqual(["a", "b"]);
    expect(nextSample(["c", "a", "d"], "b", 2)).toEqual(["c", "d"]);
    expect(nextSample(["a", "b", "c"], "b", 2)).toEqual(["c", "a"]);
    expect(nextSample(["a", "b"], "z", 5)).toEqual(["a", "b"]);
  });

  it("drops its result when someone accepts the change in the meantime", async () => {
    publish(names(10));
    await w.run();
    publish(names(9));
    const running = w.run();
    await acceptChange(w.owner, site.id, "sitemap");
    await running;
    // Whoever came first, the accepted pages are not reported again.
    await w.run();
    const reported = (await w.events()).slice(1).flatMap((e) => ((e.payload.pages ?? []) as { url: string }[]).map((p) => p.url));
    expect(reported.filter((l) => /\/p1\d$/.test(l))).toEqual([]);
  });
});

describe("WooCommerce", () => {
  let site: Awaited<ReturnType<typeof addSite>>;
  let shop: Record<string, number>;
  const API = "/wp-json/wc/store/v1/products";
  beforeEach(async () => {
    shop = { Shoes: 50, "Bags &amp; Belts": 20, Hats: 10 };
    const ids = Object.keys(shop);
    w.pages[`${API}/categories`] = () => ({ body: JSON.stringify(Object.entries(shop).map(([name, count]) => ({ id: ids.includes(name) ? ids.indexOf(name) + 1 : 99, name, count }))) });
    w.pages[API] = () => ({ body: "[{}]", headers: { "x-wp-total": String(Object.values(shop).reduce((a, b) => a + b, 0)) } });
    site = await addSite(w.owner, `${unique("w")}.com`, { hasWoocommerce: true });
    await w.run();
  });

  it("takes the first counts as normal and shows the total", async () => {
    expect(await w.alerts()).toEqual([]);
    expect((await listMonitoring(w.owner)).sites[0]).toMatchObject({ products: 80 });
    expect((await getSiteContent(w.owner, site.id)).woo?.categories.map((c) => [c.name, c.normal, c.now])).toEqual([["Bags & Belts", 20, 20], ["Hats", 10, 10], ["Shoes", 50, 50]]);
  });

  it("sends one urgent alert for a drop over 20%, and Intentional change stops it", async () => {
    shop.Shoes = 40;
    await w.run();
    expect(await w.alerts()).toEqual([]);
    shop.Shoes = 39;
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:woo"]);
    expect((await w.events())[0]).toMatchObject({ severity: "critical", payload: { cause: "products disappeared from Shoes: 50 → 39 products" } });
    await acceptChange(w.owner, site.id, "woo");
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:woo"]);
    expect(await open(site.id)).toEqual([]);
    expect(await base(site.id)).toMatchObject({ kind: "woo", setBy: w.owner.id });
    // The next drop counts from the new number.
    shop.Shoes = 20;
    await w.run();
    expect((await w.events()).at(-1)!.payload.cause).toBe("products disappeared from Shoes: 39 → 20 products");
  });

  it("reports categories that disappear, and says when they are back", async () => {
    delete shop.Hats;
    shop["Bags &amp; Belts"] = 5;
    await w.run();
    expect((await w.events())[0]!.payload).toMatchObject({ cause: "products disappeared from 2 categories", lines: ["Bags & Belts: 20 → 5 products", "Hats: 10 → gone or empty", "Products in the shop now: 55 (normal: 80)"] });
    shop.Hats = 10;
    shop["Bags &amp; Belts"] = 20;
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:woo", "check_recovered:woo"]);
  });

  it("learns growth, new categories and renames without an alert", async () => {
    shop = { Shoes: 100, "Bags &amp; Belts": 20, Hats: 10, Socks: 4 };
    await w.run();
    expect(await w.alerts()).toEqual([]);
    shop.Shoes = 70;
    await w.run();
    expect((await w.events())[0]!.payload.cause).toContain("100 → 70");
  });

  it("warns once when the Store API stops, and keeps the counts", async () => {
    const works = w.pages[`${API}/categories`]!;
    for (const answer of [404, { body: "<html>" }, { body: '{"code":"disabled"}' }]) {
      w.pages[`${API}/categories`] = answer;
      await w.run();
    }
    expect(await w.alerts()).toEqual(["check_failing:woo_api"]);
    expect((await getSiteContent(w.owner, site.id)).woo).toMatchObject({ seen: { available: false, total: 80 }, categories: { length: 3 } });
    w.pages[`${API}/categories`] = works;
    await w.run();
    expect(await w.alerts()).toEqual(["check_failing:woo_api", "check_recovered:woo_api"]);
  });

  it("stays quiet when the Store API never worked, and on other sites", async () => {
    w.pages[`${API}/categories`] = 401;
    const other = await addSite(w.owner, `${unique("x")}.com`, { hasWoocommerce: true });
    const plain = await addSite(w.owner, `${unique("y")}.com`);
    await w.run(other.id);
    await w.run(plain.id);
    expect(await w.alerts()).toEqual([]);
    expect((await getSiteContent(w.owner, other.id)).woo?.seen).toMatchObject({ available: false, reason: "HTTP 401" });
    expect((await getSiteContent(w.owner, plain.id)).woo).toBeNull();
  });

  it("reads every page of categories", async () => {
    const many = Array.from({ length: 150 }, (_, i) => ({ id: i + 1, name: `C${i + 1}`, count: 1 }));
    const domain = `${unique("m")}.com`;
    for (const page of [1, 2]) {
      w.pages[`https://${domain}${API}/categories?per_page=100&page=${page}`] = JSON.stringify(many.slice((page - 1) * 100, page * 100));
    }
    const big = await addSite(w.owner, domain, { hasWoocommerce: true });
    await w.run(big.id);
    expect((await getSiteContent(w.owner, big.id)).woo?.categories).toHaveLength(150);
  });

  it("uses the site's own limit, and can be turned off", async () => {
    const all = (o = {}) => ({ ...Object.fromEntries(SETTING_KEYS.map((k) => [k, { enabled: true }])), ...o }) as SiteChecksInput;
    await saveSiteChecks(w.owner, site.id, all({ woo: { enabled: true, config: { wooDropPercent: "50" } } }));
    shop.Shoes = 30;
    await w.run();
    expect(await w.alerts()).toEqual([]);
    shop.Shoes = 10;
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:woo"]);
    await saveSiteChecks(w.owner, site.id, all({ woo: { enabled: false } }));
    await w.run();
    expect(await open(site.id)).toEqual([]);
    expect(await w.alerts()).toHaveLength(1);
  });

  it("ignores small losses in small categories, but not an empty or missing one", async () => {
    shop.Hats = 4;
    await w.run();
    await acceptChange(w.owner, site.id, "woo");
    shop.Hats = 2;
    await w.run();
    expect(await w.alerts()).toHaveLength(1);
    shop.Hats = 1;
    await w.run();
    expect((await w.events()).at(-1)!.payload.cause).toBe("products disappeared from Hats: 4 → 1 products");
  });

  it("uses the site's own minimum", async () => {
    const all = Object.fromEntries(SETTING_KEYS.map((k) => [k, { enabled: true }])) as SiteChecksInput;
    await saveSiteChecks(w.owner, site.id, { ...all, woo: { enabled: true, config: { wooMinDrop: "6" } } });
    shop.Hats = 5;
    await w.run();
    expect(await w.alerts()).toEqual([]);
    shop.Hats = 4;
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:woo"]);
  });

  it("compares by category, not by name", () => {
    const c = (id: number, count: number) => ({ id, name: "x", count });
    const drops = (from: ReturnType<typeof c>[], to: ReturnType<typeof c>[]) => findDrops(from, to, 20, 3).map((d) => [d.id, d.from, d.to]);
    expect(drops([c(1, 10), c(2, 0)], [c(1, 8)])).toEqual([]);
    expect(drops([c(1, 10)], [c(1, 7)])).toEqual([[1, 10, 7]]);
    expect(drops([c(1, 10)], [c(2, 10)])).toEqual([[1, 10, null]]);
    // Both limits count: 3 of 100 is too small a part, 2 of 3 too few products.
    expect(drops([c(1, 100), c(2, 3)], [c(1, 97), c(2, 1)])).toEqual([]);
    // Nothing left always counts.
    expect(drops([c(1, 1), c(2, 2)], [c(2, 0)])).toEqual([[1, 1, null], [2, 2, 0]]);
  });
});

describe("hidden from Google", () => {
  it.each([
    ['<meta name="robots" content="noindex, nofollow">', true],
    ["<meta content='NOINDEX' name='Robots'>", true],
    ['<meta name="googlebot" content="none">', true],
    ['<meta name="robots" content="index, follow, max-image-preview:large">', false],
    ['<meta name="bingbot" content="noindex">', false],
    ['<!-- <meta name="robots" content="noindex"> --><p>noindex</p>', false],
  ])("%s", (html, hidden) => expect(metaHides(html)).toBe(hidden));

  it.each([
    ["noindex", true], ["nofollow, noindex", true], ["googlebot: noindex", true], ["bingbot: noindex", false],
    ["max-snippet: 50, noindex", true], ["index, follow", false], [null, false],
  ])("X-Robots-Tag: %s", (value, hidden) => expect(headerHides(value)).toBe(hidden));

  it.each([
    ["User-agent: *\nDisallow: /", true],
    ["user-agent: bingbot\nUser-Agent: *\r\ndisallow: / # closed", true],
    ["User-agent: *\nDisallow: /wp-admin/\nAllow: /wp-admin/admin-ajax.php", false],
    ["User-agent: *\nDisallow:", false],
    ["User-agent: BadBot\nDisallow: /\n\nUser-agent: *\nDisallow: /x", false],
    ["User-agent: *\nDisallow: /\nAllow: /", false],
    // Google follows its own group only.
    ["User-agent: *\nDisallow: /\n\nUser-agent: Googlebot\nDisallow: /cart", false],
    ["", false],
  ])("robots.txt %j", (txt, blocked) => expect(robotsBlocksAll(txt)).toBe(blocked));

  it("is one critical alert that closes by itself", async () => {
    const site = await addSite(w.owner, `${unique("n")}.com`);
    w.pages["/"] = { body: '<meta name="robots" content="noindex">', headers: { "x-robots-tag": "noindex" } };
    w.pages["/robots.txt"] = "User-agent: *\nDisallow: /";
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:noindex"]);
    expect((await getSiteContent(w.owner, site.id)).noindex?.hidden).toHaveLength(3);
    delete w.pages["/"];
    // No answer isn't good news yet.
    w.pages["/robots.txt"] = 503;
    await w.run();
    expect(await open(site.id)).toEqual(["noindex"]);
    delete w.pages["/robots.txt"];
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:noindex", "check_recovered:noindex"]);
  });
});

describe("access", () => {
  it("shows a Client only their own site, and doesn't let them accept changes", async () => {
    const client = await saveClient(w.owner, null, { name: unique("Client"), contactEmail: null, externalId: null });
    const mine = await addSite(w.owner, `${unique("c")}.com`, { clientId: client.id });
    const other = await addSite(w.owner, `${unique("d")}.com`);
    const viewer = await reload((await w.ws.add("client", { clientId: client.id })).ctx);
    expect((await getSiteContent(viewer, mine.id)).sitemap.seen).toBeNull();
    await expect(getSiteContent(viewer, other.id)).rejects.toThrow("permission");
    for (const kind of ["sitemap", "woo"] as const) await expect(acceptChange(viewer, mine.id, kind)).rejects.toThrow("permission");
    const stranger = (await setupWorkspace()).owner.ctx;
    await expect(getSiteContent(stranger, mine.id)).rejects.toThrow("not found");
    await expect(acceptChange(stranger, mine.id, "sitemap")).rejects.toThrow("not found");
  });
});
