import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { snapshots } from "@/modules/monitoring/schema";
import { seenInPage } from "@/modules/monitoring/hourly/seen-in-page";
import { isNewer, readPart } from "@/modules/monitoring/hourly/wp-versions";
import { listWork } from "@/modules/worklog/service";
import { workCsv } from "@/modules/worklog/csv";
import { addSite, unique } from "./helpers";
import { hourlyWorld } from "./hourly-helpers";

const home = (core: string) => `<html><head><meta name="generator" content="WordPress ${core}" />
<link rel="stylesheet" href="/wp-content/themes/astra/style.css?ver=4.1"><script src='https://cdn.example.net/wp-content/plugins/on-cdn/a.js'></script>
</head><body><script>{"url":"\\/wp-content\\/plugins\\/woocommerce\\/assets\\/a.js"}</script><img src="/wp-content/uploads/a.png"></body></html>`;
const readme = (name: string, version: string) => `=== ${name} ===\nContributors: x\nStable tag: ${version}\n`;

describe("reading versions", () => {
  it("finds WordPress, and the folders on the site itself", () => {
    const seen = seenInPage(home("6.8.1"), "https://a.test/shop/");
    expect(seen.core).toBe("6.8.1");
    expect(seen.folders).toEqual([["themes/astra", "https://a.test/wp-content/themes/astra/"], ["plugins/woocommerce", "https://a.test/wp-content/plugins/woocommerce/"]]);
    expect(seenInPage(`<link href="https://a.test/wp/wp-includes/css/dist/block-library/style.min.css?ver=6.9">`, "https://a.test/").core).toBe("6.9");
    expect(seenInPage("<html>Hello</html>", "https://a.test/")).toEqual({ core: null, folders: [] });
  });
  it("is fast on a page with one endless word", () => {
    const started = performance.now();
    seenInPage(`<img src="data:${"a".repeat(3_000_000)}/wp-content/plugins/x/">`, "https://a.test/");
    expect(performance.now() - started).toBeLessThan(500);
  });
  it("reads the files of plugins and themes, and leaves out what isn't a version", () => {
    expect(readPart("plugins/woocommerce", readme("WooCommerce", "9.2.1"))).toEqual({ name: "WooCommerce", version: "9.2.1" });
    expect(readPart("themes/astra", "/*\nTheme Name: Astra\nVersion: 4.1.0\n*/")).toEqual({ name: "Astra", version: "4.1.0" });
    expect(readPart("plugins/x", readme("X", "trunk"))).toBeNull();
    expect(readPart("plugins/x", "<html>404</html>")).toBeNull();
  });
  it.each([["6.10", "6.9", true], ["6.9", "6.9.0", false], ["6.9.1", "6.9", true], ["6.8", "6.9", false]])("%s after %s: %s", (a, b, newer) => expect(isNewer(a, b)).toBe(newer));
});

describe("updates in the work log", () => {
  let w: Awaited<ReturnType<typeof hourlyWorld>>;
  let site: Awaited<ReturnType<typeof addSite>>;
  const publish = (core: string, woo: string) => {
    w.pages["/"] = home(core);
    w.pages["/wp-content/plugins/woocommerce/readme.txt"] = readme("WooCommerce", woo);
    w.pages["/wp-content/themes/astra/style.css"] = "/*\nTheme Name: Astra\nVersion: 4.1.0\n*/";
  };
  beforeEach(async () => {
    w = await hourlyWorld();
    site = await addSite(w.owner, `${unique("wp")}.com`);
    publish("6.8.1", "9.1.0");
    await w.run();
  });

  it("writes one entry for the updates of a day, by nobody", async () => {
    expect(await listWork(w.owner, site.id)).toEqual([]);
    publish("6.9", "9.2.0");
    // Not every hour.
    await w.run();
    expect(await listWork(w.owner, site.id)).toEqual([]);
    w.later(1);
    await w.run();
    w.later(1);
    await w.run();
    const entries = await listWork(w.owner, site.id);
    expect(entries).toMatchObject([{ title: "Updated WordPress 6.9, WooCommerce 9.2.0", description: "WordPress: 6.8.1 → 6.9\nWooCommerce: 9.1.0 → 9.2.0", type: "technical", author: null, detected: true }]);
    expect(workCsv(entries)).toContain("Seen on the site");
  });

  it("isn't fooled by an old cached page, or by a file that is gone for a day", async () => {
    publish("6.8", "9.1.0");
    w.pages["/wp-content/plugins/woocommerce/readme.txt"] = 403;
    w.later(1);
    await w.run();
    publish("6.8.1", "9.1.0");
    w.later(1);
    await w.run();
    expect(await listWork(w.owner, site.id)).toEqual([]);
    const rows = await db.select().from(snapshots).where(eq(snapshots.siteId, site.id));
    expect(rows.find((r) => r.kind === "wordpress")!.data).toMatchObject({ core: "6.8.1", parts: { "plugins/woocommerce": { version: "9.1.0" } } });
  });
});
