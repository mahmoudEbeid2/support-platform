import { describe, expect, it } from "vitest";
import type { FetchResult } from "@/core/http/safe-fetch";
import { probeSite, type ProbeOptions } from "@/modules/monitoring/checks";
import { MIN_SAMPLES } from "@/modules/monitoring/checks/content";
import { CHECK_KEYS, type CheckKey } from "@/modules/monitoring/checks/meta";
import { isActive, mergeConfig, monitoringDefaults, type CheckConfig } from "@/modules/monitoring/config";

const site = { id: "1", workspaceId: "1", domain: "shop.com", url: "https://shop.com/" };
const HOME = `<html><head><title>Shop</title></head><body><h1>Welcome &amp; enjoy</h1>${"<p>Products</p>".repeat(200)}</body></html>`;

const response = (body = HOME, o: { status?: number; url?: string; headers?: Record<string, string> } = {}): FetchResult => ({
  status: o.status ?? 200,
  url: o.url ?? site.url,
  headers: new Headers(o.headers),
  body,
});
const dnsError = (code: string) => async () => {
  throw Object.assign(new Error(code), { code });
};

function probe(get: FetchResult | Error, o: { config?: Partial<CheckConfig>; previous?: ProbeOptions["previous"]; active?: CheckKey[] } & Partial<Pick<ProbeOptions, "resolve" | "signal">> = {}) {
  let fetches = 0;
  const run = probeSite(site, {
    get: async () => {
      fetches++;
      if (get instanceof Error) throw get;
      return get;
    },
    resolve: o.resolve ?? (async () => ["1.2.3.4"]),
    config: { ...mergeConfig(monitoringDefaults, []), ...o.config },
    active: new Set(o.active ?? CHECK_KEYS),
    previous: o.previous ?? {},
    signal: o.signal ?? new AbortController().signal,
  });
  return run.then((results) => ({ results, fetches }));
}
const statuses = (r: Awaited<ReturnType<typeof probe>>) => Object.fromEntries(Object.entries(r.results).map(([k, v]) => [k, v.status]));

describe("a healthy site", () => {
  it("passes every check with one page fetch", async () => {
    const r = await probe(response(), { config: { text: "Welcome & enjoy" } });
    expect(statuses(r)).toEqual({ dns: "ok", http: "ok", wp_error: "ok", slow: "ok", redirect: "ok", must_contain: "ok", page_size: "ok" });
    expect(r.results.http).toMatchObject({ httpStatus: 200, ms: expect.any(Number) });
    expect(r.fetches).toBe(1);
  });
});

describe("dns", () => {
  it("shows an address once, when a resolver repeats it", async () => {
    const r = await probe(response(), { resolve: async () => ["185.0.2.17", "185.0.2.17", "185.0.2.4"] });
    expect(r.results.dns?.details).toBe("185.0.2.17, 185.0.2.4");
  });
  it.each([["ENOTFOUND", "NXDOMAIN"], ["ESERVFAIL", "SERVFAIL"], ["ENODATA", "No address"]])("%s fails and skips the rest", async (code, error) => {
    const r = await probe(response(), { resolve: dnsError(code) });
    expect(r.results.dns).toMatchObject({ status: "fail", error });
    expect(Object.keys(r.results)).toEqual(["dns"]);
    expect(r.fetches).toBe(0);
  });
  it("doesn't blame the site when our DNS server is silent", async () => {
    expect(statuses(await probe(response(), { resolve: dnsError("ETIMEOUT") }))).toMatchObject({ dns: "ok", http: "ok" });
  });
});

describe("http", () => {
  it.each([500, 502, 503, 522, 404, 401, 410])("HTTP %i fails", async (status) => {
    const r = await probe(response("Oops", { status }));
    expect(statuses(r)).toEqual({ dns: "ok", http: "fail" });
    expect(r.results.http).toMatchObject({ httpStatus: status, error: `HTTP ${status}` });
  });
  it.each([
    [new DOMException("x", "TimeoutError"), "timeout after 15s"],
    [new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "ECONNREFUSED" }) }), "the server refused the connection"],
    [new TypeError("fetch failed", { cause: Object.assign(new Error("x"), { code: "CERT_HAS_EXPIRED" }) }), "the SSL certificate has expired"],
    [new TypeError("fetch failed", { cause: new Error("redirect count exceeded") }), "redirect count exceeded"],
  ])("explains %s", async (error, details) => {
    const r = await probe(error);
    expect(r.results.http).toMatchObject({ status: "fail", details });
    expect(statuses(r)).toEqual({ dns: "ok", http: "fail" });
  });
  it.each([
    ["403", response("Forbidden", { status: 403 })],
    ["429", response("Slow down", { status: 429 })],
    ["a challenge with the Cloudflare header", response("", { status: 503, headers: { "cf-mitigated": "challenge" } })],
    ["a challenge page with HTTP 200", response("<title>Just a moment...</title>")],
    ["a challenge page with HTTP 503", response("<title>Just a moment...</title>", { status: 503 })],
  ])("%s is blocked, not down", async (_, res) => {
    // Even with a required text that is not on the challenge page.
    expect(statuses(await probe(res, { config: { text: "Welcome" } }))).toEqual({ dns: "ok", http: "blocked" });
  });
  it("accepts normal pages with a Cloudflare script", async () => {
    const html = HOME.replace("</body>", '<script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></body>');
    expect((await probe(response(html))).results.http?.status).toBe("ok");
  });
  it("throws instead of failing the site when the worker stops", async () => {
    await expect(probe(new Error("aborted"), { signal: AbortSignal.abort(new Error("stopping")) })).rejects.toThrow("stopping");
  });
});

describe("wp_error", () => {
  const wpDie = (text: string) => `<html><body id="error-page"><div class="wp-die-message"><p>${text}</p></div></body></html>`;
  it.each([
    ["critical error", wpDie("There has been a critical error on this website."), "WordPress critical error"],
    ["database", "<html><body><h1>Error establishing a database connection</h1></body></html>", "WordPress can't connect to its database"],
    ["maintenance", wpDie("Briefly unavailable for scheduled maintenance. Check back in a minute."), "WordPress is stuck in maintenance mode"],
    ["translated critical error", wpDie("Bu sitede ciddi bir sorun oluştu."), "WordPress error page"],
    ["critical error in the middle of a long page", HOME.replace("</body>", wpDie("There has been a critical error on this website.")), "WordPress critical error"],
    ["PHP warning", HOME.replace("<h1>", "<br />\n<b>Warning</b>:  Undefined variable $x in <b>/var/www/a.php</b> on line <b>12</b><br />\n<h1>"), "PHP Warning"],
    ["PHP fatal", HOME.replace("<h1>", "Fatal error: Uncaught Error: boom in /var/www/a.php:3\nStack trace:\n#0 {main}\n  thrown in /var/www/a.php on line 3<h1>"), "PHP Fatal error"],
  ])("finds a %s with HTTP 200", async (_, html, error) => {
    const r = await probe(response(html), { config: { text: "not there" } });
    expect(r.results.wp_error).toMatchObject({ status: "fail", error });
    // No second alert for the missing text.
    expect(r.results.must_contain).toBeUndefined();
  });
  it("says where: the text on the page, and the page in WordPress", async () => {
    const html = HOME.replace(/<body[^>]*>/, '<body class="home page-id-7">').replace("<h1>", "<b>Warning</b>: Undefined variable $x in /var/www/a.php on line 12<h1>");
    const { finding } = (await probe(response(html))).results.wp_error!;
    expect(finding).toMatchObject({ url: "https://shop.com/", object: { type: "post", id: 7 }, text: expect.stringMatching(/^Warning: Undefined.*line 12$/) });
  });
  it("is also found behind HTTP 500", async () => {
    expect(statuses(await probe(response(wpDie("There has been a critical error."), { status: 500 })))).toEqual({ dns: "ok", http: "fail", wp_error: "fail" });
  });
  it.each([
    ["an article about the error", HOME.replace("<h1>", "<h2>Fix “There has been a critical error on this website”</h2><h1>")],
    ["a code sample", HOME.replace("<h1>", "<pre>Warning: foo() in /var/www/a.php on line 3</pre><h1>")],
    ["a shop warning", HOME.replace("<h1>", "Warning: only 3 left. Shop on line 5 of the metro.<h1>")],
    ["theme CSS", HOME.replace("</head>", "<style>.wp-die-message{color:red}</style></head>")],
  ])("ignores %s", async (_, html) => {
    expect((await probe(response(html))).results.wp_error?.status).toBe("ok");
  });
});

describe("redirect", () => {
  const to = (url: string, allowedHosts: string[] = []) => probe(response(HOME, { url }), { config: { allowedHosts, text: "nope" } });
  it.each(["https://shop.com/en", "https://www.shop.com/"])("accepts %s", async (url) => {
    expect((await to(url)).results.redirect?.status).toBe("ok");
  });
  it("accepts allowed hosts, with or without www", async () => {
    expect((await to("https://www.other.com/", ["other.com"])).results.redirect?.status).toBe("ok");
  });
  it("fails on another host and names it", async () => {
    const r = await to("https://casino.example/");
    expect(r.results.redirect).toMatchObject({ status: "fail", details: "the site redirects to casino.example" });
    expect(r.results.must_contain).toBeUndefined();
  });
});

describe("must_contain", () => {
  it("fails when the text is missing", async () => {
    expect((await probe(response(), { config: { text: "Add to cart" } })).results.must_contain?.status).toBe("fail");
  });
  it("is off without a text, and any check can be turned off", () => {
    const config = mergeConfig(monitoringDefaults, []);
    expect(isActive("must_contain", [], config)).toBe(false);
    expect(isActive("must_contain", [], { ...config, text: "x" })).toBe(true);
    expect(isActive("http", [{ check: "http", enabled: false, config: {} }], config)).toBe(false);
  });
});

describe("slow", () => {
  it("compares with the limit", async () => {
    expect((await probe(response(), { config: { slowSeconds: 5 } })).results.slow?.status).toBe("ok");
    expect((await probe(response(), { config: { slowSeconds: -1 } })).results.slow?.status).toBe("fail");
  });
});

describe("page_size", () => {
  const previous = (samples: number) => ({ page_size: { average: 100_000, samples } });
  it("fails on a big drop and keeps the average", async () => {
    const r = await probe(response("x".repeat(20_000)), { previous: previous(50) });
    expect(r.results.page_size).toMatchObject({ status: "fail", error: "Page is 80% smaller", metrics: { average: 100_000 } });
  });
  it("accepts small changes and follows them", async () => {
    const r = await probe(response("x".repeat(60_000)), { previous: previous(50) });
    expect(r.results.page_size?.status).toBe("ok");
    expect(r.results.page_size!.metrics!.average).toBeLessThan(100_000);
  });
  it("waits for enough samples", async () => {
    expect((await probe(response("x"), { previous: previous(MIN_SAMPLES - 1) })).results.page_size?.status).toBe("ok");
  });
});

describe("configuration", () => {
  it("puts the site's values over the defaults and survives invalid ones", () => {
    const rows = [
      { check: "http", enabled: true, config: { timeoutSeconds: 25 } },
      { check: "slow", enabled: true, config: { slowSeconds: "fast" } },
      { check: "redirect", enabled: true, config: { allowedHosts: ["other.com"] } },
    ];
    expect(mergeConfig(monitoringDefaults, rows)).toEqual({ timeoutSeconds: 25, slowSeconds: 5, pageSizeDropPercent: 70, wooDropPercent: 20, wooMinDrop: 3, manyPagesPercent: 20, sitemapSample: 20, allowedHosts: ["other.com"], text: "" });
  });
});
