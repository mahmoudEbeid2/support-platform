import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { siteAccess } from "@/core/sites/schema";
import { addPages, attachDesign, endRedesign, getRedesign, openPages, removePage, setPageStatus, startRedesign, updatePage } from "@/modules/links/redesign";
import { menuPages, suggestPages } from "@/modules/links/redesign-pages";
import { addLink } from "@/modules/links/service";
import { workLogEntries } from "@/modules/worklog/schema";
import { addSite, setupWorkspace } from "./helpers";

describe("the pages of a site", () => {
  const site = "https://shop.example.com/";
  it("come from the menu, with the names visitors see", () => {
    const html = `<header><a href="/">Logo</a><nav><a href="/about-us/">About us</a><a href="https://www.shop.example.com/contact?x=1#form"> Contact </a><a href="/cart">Cart</a><a href="https://other.example.org/x">Else</a><a href="tel:1">Call</a><a href="/shop"><img></a></nav></header><footer><a href="/privacy">Privacy</a></footer>`;
    expect(menuPages(html, site).map((p) => [p.name, new URL(p.url).pathname])).toEqual([["Logo", "/"], ["About us", "/about-us/"], ["Contact", "/contact"]]);
  });
  it("start with the homepage, and one product stands for all", () => {
    const map = ["/", "/about-us", "/faq/", "/product/a", "/product/b", "/product-category/shoes/", "/blog/post-1", "/wp-login.php", "/%D8%A7%D8%AA%D8%B5%D9%84"].map((p) => `https://shop.example.com${p}`);
    expect(suggestPages(site, [{ name: "About us", url: `${site}about-us/` }], map).map((p) => p.name)).toEqual(["Home", "About us", "Category page", "Product page", "Faq", "اتصل"]);
    expect(suggestPages(site, [], Array.from({ length: 200 }, (_, i) => `${site}post-${i}`)).map((p) => p.name)).toEqual(["Home"]);
  });
});

describe("a redesign", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser, dev: CurrentUser, designer: CurrentUser;
  let site: { id: string };
  const start = (names = ["Home", "About"]) => startRedesign(owner, site.id, { title: "Redesign 2027", ownerId: designer.id, dueOn: "2027-02-01", pages: names.map((name) => ({ name, currentUrl: `https://one.example.com/${name.toLowerCase()}` })) });
  const page = async (name: string) => (await getRedesign(dev, site.id))!.pages.find((p) => p.name === name)!;
  const news = async (type: string) => (await db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.type, `links.${type}`))).orderBy(events.createdAt)).map((e) => `${e.payload.page}: ${e.payload.status}`);
  beforeEach(async () => {
    ws = await setupWorkspace();
    owner = ws.owner.ctx;
    site = await addSite(owner, "one.example.com");
    dev = (await ws.add("developer")).ctx;
    designer = (await ws.add("designer")).ctx;
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: site.id, userId: designer.id, responsibility: "design" });
  });

  it("runs once per site, for people who may change links", async () => {
    await start();
    await expect(start()).rejects.toThrow("already");
    expect(await getRedesign(dev, site.id)).toMatchObject({ title: "Redesign 2027", owner: expect.any(String), dueOn: "2027-02-01", live: 0, status: "running" });
    const client = (await ws.add("client")).ctx;
    await expect(getRedesign(client, site.id)).rejects.toThrow();
    const stranger = (await setupWorkspace()).owner.ctx;
    await expect(setPageStatus(stranger, (await page("Home")).id, "live")).rejects.toThrow("not found");
  });

  it("goes from the design to live: news at every step, the design team reviews, and the work log knows", async () => {
    await start();
    const home = await page("Home");
    expect((await openPages(designer)).map((p) => p.name)).toEqual(["Home", "About"]);
    await addLink(designer, { siteId: site.id, type: "design", name: "Homepage", url: "https://www.figma.com/design/AbC/Home" }, { also: (tx, link) => attachDesign(tx, designer, home.id, link) });
    expect(await page("Home")).toMatchObject({ status: "design_received", design: { name: "Homepage", number: 1 } });
    await setPageStatus(dev, home.id, "in_progress");
    await setPageStatus(dev, home.id, "implemented");
    expect(await news("page_to_review")).toEqual(["Home: implemented"]);
    // Whoever looks after the design hears about it by email.
    expect(new Set((await db.select().from(notifications).where(and(eq(notifications.workspaceId, ws.workspace.id), eq(notifications.channel, "email")))).map((n) => n.recipient))).toEqual(new Set([designer.email.toLowerCase()]));
    await setPageStatus(designer, home.id, "reviewed");
    await setPageStatus(dev, home.id, "live");
    expect(await news("page_status")).toEqual(["Home: design_received", "Home: in_progress", "Home: reviewed", "Home: live"]);
    // Back and live again is not new work.
    await setPageStatus(dev, home.id, "in_progress");
    await setPageStatus(dev, home.id, "live");
    const log = await db.select().from(workLogEntries).where(eq(workLogEntries.siteId, site.id));
    expect(log.map((w) => [w.title, w.source, w.type, w.authorId])).toEqual([["New design live: Home", "redesign", "design", dev.id]]);
    expect((await getRedesign(dev, site.id))!.live).toBe(1);
  });

  it("can change its pages, and ends when all are live", async () => {
    const r = await start();
    await addPages(dev, r.id, [{ name: "Contact", currentUrl: "" }]);
    expect((await getRedesign(dev, site.id))!.pages.map((p) => p.name)).toEqual(["Home", "About", "Contact"]);
    await removePage(dev, (await page("About")).id);
    await updatePage(dev, (await page("Contact")).id, { name: "Contact us", currentUrl: "", assigneeId: dev.id, linkId: "", notes: "With a map" });
    expect(await page("Contact us")).toMatchObject({ assigneeId: dev.id, notes: "With a map", status: "waiting_design" });
    await expect(updatePage(dev, (await page("Home")).id, { name: "Home", currentUrl: "", assigneeId: crypto.randomUUID(), linkId: "" })).rejects.toThrow("see the site");
    await expect(endRedesign(owner, r.id, "finished")).rejects.toThrow("2 pages aren't live yet");
    for (const p of (await getRedesign(dev, site.id))!.pages) await setPageStatus(dev, p.id, "live");
    await expect(removePage(dev, (await page("Home")).id)).rejects.toThrow("stays");
    await endRedesign(owner, r.id, "finished");
    await expect(setPageStatus(dev, (await page("Home")).id, "reviewed")).rejects.toThrow("over");
    expect(await getRedesign(dev, site.id, { running: true })).toBeNull();
    expect((await getRedesign(dev, site.id))!.status).toBe("finished");
    await start(["New"]);
    expect((await getRedesign(dev, site.id))!.pages.map((p) => p.name)).toEqual(["New"]);
  });

  it("shows a private design only to its people, and never one of another site", async () => {
    await start();
    const home = await page("Home");
    const { link } = await addLink(designer, { siteId: site.id, type: "design", name: "Secret", url: "https://www.figma.com/design/AbC/Home", private: true }, { also: (tx, l) => attachDesign(tx, designer, home.id, l) });
    expect(await page("Home")).toMatchObject({ design: null, linkId: link.id, status: "design_received" });
    // Saving the form keeps it.
    await updatePage(dev, home.id, { name: "Home", currentUrl: "", assigneeId: "", linkId: link.id });
    expect((await page("Home")).linkId).toBe(link.id);
    const other = await addSite(owner, "two.example.com");
    const { link: far } = await addLink(owner, { siteId: other.id, type: "design", name: "Far", url: "https://www.figma.com/design/AbD/Home" });
    await expect(updatePage(owner, home.id, { name: "Home", currentUrl: "", assigneeId: "", linkId: far.id })).rejects.toThrow("another site");
  });
});
