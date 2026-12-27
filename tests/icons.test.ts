import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import type { Fetcher } from "@/core/http/safe-fetch";
import { iconUrls } from "@/core/sites/icon-urls";
import { getSiteIcon, imageType, MAX_ICON_BYTES, refreshIcon, refreshIconIfDue } from "@/core/sites/icons";
import { siteAccess, siteIcons } from "@/core/sites/schema";
import { getSite } from "@/core/sites/service";
import { getSitesList } from "@/modules/monitoring/sites-list";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const png = (extra = "") => Buffer.concat([Buffer.from("\x89PNG\r\n\x1a\n", "latin1"), Buffer.from(extra)]);
const answer = (status: number, url: string, o: { body?: string; bytes?: Buffer } = {}) => ({ status, url, headers: { get: () => null }, body: "", ...o });

describe("iconUrls", () => {
  const page = "https://www.example.com/";
  it("reads what the page names, the smallest sharp one first, and the usual place last", () => {
    // As WordPress writes it. This site has no /favicon.ico.
    const html = `<link rel='stylesheet' id='elementor-icons-css' href='/icons.css'>
      <link rel="icon" href="https://www.example.com/a-32x32.png" sizes="32x32" />
      <link rel="icon" href="/a-192x192.png" sizes="192x192" />
      <link rel="apple-touch-icon" href="/a-180x180.png" />`;
    expect(iconUrls(html, page)).toEqual(["a-180x180.png", "a-192x192.png", "a-32x32.png", "favicon.ico"].map((f) => page + f));
  });
  it("takes old and odd spellings, and nothing that isn't on the web", () => {
    expect(iconUrls(`<LINK REL="Shortcut Icon" HREF="//cdn.example.com/x.ico"><link rel=icon href="data:,"><link rel=icon href="file:///etc/passwd"><link rel=icon href="http://[">`, page)).toEqual(["https://cdn.example.com/x.ico", `${page}favicon.ico`]);
    expect(iconUrls("", page)).toEqual([`${page}favicon.ico`]);
  });
});

it("knows an image from its content", () => {
  expect(imageType(png())).toBe("image/png");
  expect(imageType(Buffer.from([0, 0, 1, 0, 1, 0, 16, 16]))).toBe("image/x-icon");
  expect(imageType(Buffer.from('<?xml version="1.0"?>\n<svg xmlns="x"></svg>'))).toBe("image/svg+xml");
  expect(imageType(Buffer.from("<!doctype html><html><svg></svg></html>"))).toBeNull();
  expect(imageType(Buffer.alloc(0))).toBeNull();
});

describe("refreshIcon", () => {
  it("keeps the icon here, for people who may see the site", async () => {
    const ws = await setupWorkspace();
    const owner = ws.owner.ctx;
    const site = await addSite(owner, `${unique("icon")}.com`);
    expect((await getSite(owner, site.id)).icon).toBeNull();
    const calls: string[] = [];
    let file: Buffer | null = png("one");
    const get: Fetcher = async (url) => {
      calls.push(url);
      if (url === site.url) return answer(200, url, { body: '<link rel="icon" href="/big.png" sizes="64x64"><link rel="icon" href="/ok.png" sizes="32x32">' });
      if (url.endsWith("/big.png")) return answer(200, url, { bytes: Buffer.concat([png(), Buffer.alloc(MAX_ICON_BYTES)]) });
      return url.endsWith("/ok.png") && file ? answer(200, url, { bytes: file }) : answer(404, url, { bytes: Buffer.from("no") });
    };
    const at = (days: number) => new Date(Date.UTC(2026, 11, 1 + days));

    // The first one is too large.
    await refreshIconIfDue(site, { get, now: at(0) });
    expect((await getSiteIcon(owner, site.id))).toMatchObject({ data: png("one"), contentType: "image/png" });
    const { icon } = await getSite(owner, site.id);
    expect(icon).toMatch(new RegExp(`^/api/sites/${site.id}/icon\\?v=[0-9a-f]{16}$`));
    expect((await getSitesList(owner)).sites[0]!.icon).toBe(icon);

    // Once a week is enough.
    calls.length = 0;
    await refreshIconIfDue(site, { get, now: at(6) });
    expect(calls).toEqual([]);
    file = png("two");
    await refreshIconIfDue(site, { get, now: at(8) });
    expect((await getSite(owner, site.id)).icon).not.toBe(icon);
    // Not there for a moment: we still have it.
    file = null;
    await refreshIcon(site, { get, now: at(9) });
    expect((await getSiteIcon(owner, site.id))?.data).toEqual(png("two"));
    // A site that doesn't answer isn't an error either.
    await refreshIcon(site, { get: async () => { throw new Error("down"); } });
    expect(await getSiteIcon(owner, site.id)).not.toBeNull();
    // Another address, another icon.
    await refreshIcon({ ...site, url: "https://moved.example.com/" }, { get });
    expect(await getSiteIcon(owner, site.id)).toBeNull();
    expect(await db.select().from(siteIcons).where(eq(siteIcons.siteId, site.id))).toHaveLength(1);

    file = png("three");
    await refreshIcon(site, { get });
    const client = await ws.add("client");
    expect(await getSiteIcon(client.ctx, site.id)).toBeNull();
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: site.id, userId: client.ctx.id });
    expect(await getSiteIcon(await reload(client.ctx), site.id)).not.toBeNull();
    expect(await getSiteIcon((await setupWorkspace()).owner.ctx, site.id)).toBeNull();
  });
});
