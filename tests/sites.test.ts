import { MockAgent } from "undici";
import { describe, expect, it } from "vitest";
import { listClients, slugify } from "@/core/clients/service";
import { describeError, fetchWith, isPublicIp, safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import { discoverSite } from "@/core/sites/discovery";
import { parseDomain } from "@/core/sites/domain";
import { importSites, parseCsv, previewImport } from "@/core/sites/import";
import { createSite, getSite, listSites, rediscoverSite, setSiteArchived } from "@/core/sites/service";
import { addSite, setupWorkspace, siteData } from "./helpers";

describe("domains", () => {
  it("normalizes input", () => {
    expect(parseDomain("https://www.Shop.Example.com.tr/path")).toEqual({
      domain: "shop.example.com.tr",
      registrableDomain: "example.com.tr",
    });
    expect(parseDomain("example.com.my").registrableDomain).toBe("example.com.my");
  });
  it.each(["", "localhost", "db", "127.0.0.1", "http://[::1]/", "com.tr", "not a domain", "server.internal"])("rejects %j", (v) => {
    expect(() => parseDomain(v)).toThrow();
  });
  it("makes slugs from any script", () => {
    expect(slugify("Ünlü Hayvancılık A.Ş.")).toBe("unlu-hayvancilik-a-s");
    expect(slugify("شركة الدواء")).toBe("شركة-الدواء");
  });
});

describe("SSRF guard", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.18.0.2", "192.168.1.1", "169.254.169.254", "0.0.0.0",
    "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1", "2002:7f00:1::",
  ])("blocks %s", (ip) => expect(isPublicIp(ip)).toBe(false));
  it.each(["1.1.1.1", "172.15.0.1", "2606:4700::1111"])("allows %s", (ip) => expect(isPublicIp(ip)).toBe(true));
  it.each(["http://127.0.0.1:5544/", "http://[::1]:5544/", "http://localhost:5544/"])("refuses to connect to %s", async (url) => {
    const err = await safeFetch(url).then(() => null, describeError);
    expect(err).toMatch(/private address/);
  });
});

describe("redirects", () => {
  const web = () => {
    const mock = new MockAgent();
    mock.disableNetConnect();
    return { mock, get: fetchWith(mock), at: (origin: string) => mock.get(origin) };
  };
  it("follows them, and keeps passwords for the server they were meant for", async () => {
    const { get, at } = web();
    const seen: unknown[] = [];
    at("https://a.example").intercept({ path: "/" }).reply(302, "", { headers: { location: "/next" } });
    at("https://a.example").intercept({ path: "/next" }).reply(301, "", { headers: { location: "https://b.example/end" } });
    at("https://b.example").intercept({ path: "/end" }).reply(200, (o) => (seen.push(Object.fromEntries(new Headers(o.headers as Record<string, string>))), "hello"));
    expect(await get("https://a.example/", { headers: { Authorization: "x", accept: "text/html" } })).toMatchObject({ status: 200, url: "https://b.example/end", body: "hello" });
    expect(seen[0]).toMatchObject({ accept: "text/html" });
    expect(seen[0]).not.toHaveProperty("authorization");
  });
  it.each(["http://127.0.0.1/", "http://169.254.169.254/latest", "http://[::1]/", "file:///etc/passwd", "data:text/html,hi"])("refuses one to %s", async (location) => {
    const { get, at } = web();
    at("https://a.example").intercept({ path: "/" }).reply(302, "", { headers: { location } });
    await expect(get("https://a.example/")).rejects.toThrow(/private address|Only http/);
  });
  it("stops in a circle", async () => {
    const { get, at } = web();
    at("https://a.example").intercept({ path: "/" }).reply(302, "", { headers: { location: "/" } }).persist();
    await expect(get("https://a.example/")).rejects.toThrow("redirect count exceeded");
  });
});

const fake =
  (pages: Record<string, { status?: number; body?: string; url?: string }>): Fetcher =>
  async (url) => {
    const p = pages[url];
    if (!p) return { status: 404, url, headers: new Headers(), body: "" };
    return { status: p.status ?? 200, url: p.url ?? url, headers: new Headers(), body: p.body ?? "" };
  };
const sslExpiry = async () => "2027-01-01T00:00:00.000Z";

describe("discovery", () => {
  it("finds WordPress, WooCommerce, the sitemap and the expiry", async () => {
    const d = await discoverSite("example.com", {
      sslExpiry,
      get: fake({
        "https://example.com/": { url: "https://www.example.com/", body: "<title>Vet &amp; Farm</title>" },
        "https://www.example.com/wp-json/": { body: JSON.stringify({ namespaces: ["wp/v2", "wc/store", "wc/store/v1"] }) },
        "https://www.example.com/robots.txt": { body: "User-agent: *\nSitemap: https://www.example.com/broken.xml\n" },
        "https://www.example.com/sitemap_index.xml": { body: "<?xml version='1.0'?><sitemapindex></sitemapindex>" },
        "https://rdap.verisign.com/com/v1/domain/example.com": {
          body: JSON.stringify({ events: [{ eventAction: "expiration", eventDate: "2027-08-13T04:00:00Z" }] }),
        },
      }),
    });
    expect(d).toMatchObject({
      reachable: true,
      platform: "wordpress",
      hasWoocommerce: true,
      title: "Vet & Farm",
      finalHost: "www.example.com",
      sitemapUrl: "https://www.example.com/sitemap_index.xml",
      domainExpiresAt: "2027-08-13T04:00:00.000Z",
      sslValidTo: "2027-01-01T00:00:00.000Z",
      warnings: [],
    });
  });

  it("warns about a blocked site and an unexpected redirect", async () => {
    const blocked = await discoverSite("example.com", { sslExpiry, get: fake({ "https://example.com/": { status: 403 } }) });
    expect(blocked.warnings.join()).toContain("blocks our requests");
    const moved = await discoverSite("example.com", { sslExpiry, get: fake({ "https://example.com/": { url: "https://casino.net/" } }) });
    expect(moved.warnings.join()).toContain("redirects to casino.net");
  });

  it("survives a site that is down", async () => {
    const get = async () => {
      throw new Error("boom");
    };
    expect(await discoverSite("example.com", { sslExpiry, get })).toMatchObject({ reachable: false, platform: null });
  });

  it("re-runs without touching the edited fields", async () => {
    const { owner } = await setupWorkspace();
    const site = await addSite(owner.ctx, "example.com", { name: "My name" });
    const found = await discoverSite("example.com", { sslExpiry, get: fake({ "https://example.com/": { body: "<title>Other</title>" } }) });
    await rediscoverSite(owner.ctx, site.id, async () => found);
    const after = await getSite(owner.ctx, site.id);
    expect(after.name).toBe("My name");
    expect(after.discovery?.title).toBe("Other");
  });
});

describe("sites", () => {
  it("refuses duplicates but allows a domain again after archiving", async () => {
    const { owner } = await setupWorkspace();
    const first = await addSite(owner.ctx, "dup.com");
    await expect(addSite(owner.ctx, "www.dup.com")).rejects.toThrow("already in the system");
    await setSiteArchived(owner.ctx, first.id, true);
    await addSite(owner.ctx, "dup.com");
    await expect(setSiteArchived(owner.ctx, first.id, false)).rejects.toThrow("already in the system");
  });

  it("refuses javascript: links", async () => {
    const { owner } = await setupWorkspace();
    await expect(
      createSite(owner.ctx, siteData("xss.com", { links: [{ type: "other", url: "javascript:alert(1)" }] })),
    ).rejects.toThrow();
  });

  it("treats % in a search as text", async () => {
    const { owner } = await setupWorkspace();
    await addSite(owner.ctx, "search.com");
    expect(await listSites(owner.ctx, { q: "%" })).toEqual([]);
    expect(await listSites(owner.ctx, { q: "SEARCH" })).toHaveLength(1);
  });
});

describe("import", () => {
  it("parses quoted CSV, CRLF and semicolons", () => {
    expect(parseCsv('\uFEFFname;url\r\n"A; ""B""";a.com\r\n\r\n"multi\nline";b.com')).toEqual([
      { name: 'A; "B"', url: "a.com" },
      { name: "multi\nline", url: "b.com" },
    ]);
  });

  it("previews, then imports exactly the new rows", async () => {
    const { owner } = await setupWorkspace();
    await addSite(owner.ctx, "existing.com");
    const json = JSON.stringify({
      sites: [
        {
          name: "One", url: "https://one.com", technicalStatus: "ok", needsUpdate: false, client: "Vet Co",
          links: [{ type: "newDesign", url: "https://figma.com/x" }, { type: "x", url: "nope" }],
        },
        { name: "Again", url: "http://www.one.com" },
        { url: "existing.com" },
        { name: "No url" },
        { domain: "two.com.tr", client: "vet co" },
      ],
    });
    const preview = await previewImport(owner.ctx, json);
    expect(preview.map((r) => r.status)).toEqual(["new", "duplicate", "duplicate", "invalid", "new"]);
    expect(await listSites(owner.ctx)).toHaveLength(1);
    expect(await importSites(owner.ctx, json)).toBe(2);
    const all = await listSites(owner.ctx);
    const one = await getSite(owner.ctx, all.find((s) => s.domain === "one.com")!.id);
    expect(one.legacy).toEqual({ technicalStatus: "ok", needsUpdate: false });
    expect(one.links).toMatchObject([{ type: "new_design", url: "https://figma.com/x" }]);
    expect(await listClients(owner.ctx)).toMatchObject([{ name: "Vet Co", sites: 2 }]);
    await expect(importSites(owner.ctx, json)).rejects.toThrow("nothing new");
  });

  it("rejects broken files with a readable message", async () => {
    const { owner } = await setupWorkspace();
    await expect(previewImport(owner.ctx, "{oops")).rejects.toThrow("not valid JSON");
    await expect(previewImport(owner.ctx, '{"a":1}')).rejects.toThrow('"sites" array');
  });
});
