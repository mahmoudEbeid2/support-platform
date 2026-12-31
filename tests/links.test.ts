import { readFileSync } from "node:fs";
import { and, eq } from "drizzle-orm";
import sharp from "sharp";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import type { Fetcher } from "@/core/http/safe-fetch";
import { inboxItems } from "@/core/inbox/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { rolePermissions } from "@/core/permissions/schema";
import { siteAccess } from "@/core/sites/schema";
import { teamMembers, teams } from "@/core/teams/schema";
import { importFigmaVersions } from "@/modules/links/figma";
import { cleanupLinkFiles, getLinkFile, uploadLinkFile } from "@/modules/links/files";
import { checkLinks, checkStaging } from "@/modules/links/health";
import { accountsFor } from "@/modules/links/match";
import { look, nextHealth, readAnswer } from "@/modules/links/preview";
import { linkFiles, links, linkVersions } from "@/modules/links/schema";
import { addLink, addVersion, approve, getLink, listLinks, makeCurrent, previewLink, requestReview, setLinkAccess, setLinkStatus, setPinned, updateLink } from "@/modules/links/service";
import { knownLinks } from "@/modules/links/ui/link-card";
import { detectSource, kindOf, nameFromAddress, type SourceKey, type SourceMeta } from "@/modules/links/source";
import { probeAddresses } from "@/modules/monitoring/uptime";
import { createTicket, getTicket, linkToTicket, ticketChoices } from "@/modules/tickets/service";
import { workLogEntries } from "@/modules/worklog/schema";
import { addSite, reload, setupWorkspace } from "./helpers";

const K = "AbCdEf123456";
const TABLE: [string, SourceKey, SourceMeta][] = [
  [`https://www.figma.com/file/${K}/Homepage?node-id=12-34&t=x`, "figma", { what: "Design file", file: K, node: "12:34" }],
  [`https://www.figma.com/design/${K}/Homepage?node-id=0%3A1&version-id=998`, "figma", { what: "Design file", file: K, node: "0:1", version: "998" }],
  [`https://figma.com/proto/${K}/Homepage`, "figma", { what: "Prototype", file: K }],
  [`https://www.figma.com/board/${K}/Ideas`, "figma", { what: "FigJam board", file: K }],
  [`https://www.figma.com/slides/${K}/Deck`, "figma", { what: "Slides", file: K }],
  [`https://www.figma.com/design/${K}/branch/Zz99/Homepage`, "figma", { what: "Design file", file: "Zz99" }],
  [`https://www.figma.com/embed?embed_host=share&url=${encodeURIComponent(`https://www.figma.com/file/${K}/A`)}`, "figma", { what: "Design file", file: K }],
  ["https://www.figma.com/files/recent", "figma", {}],
  ["https://drive.google.com/file/d/1abc/view?usp=sharing", "google_drive", { what: "File", file: "1abc" }],
  ["https://drive.google.com/open?id=1abc", "google_drive", { what: "File", file: "1abc" }],
  ["https://drive.google.com/drive/folders/1fold?usp=sharing", "google_drive", { what: "Folder", file: "1fold" }],
  ["https://drive.google.com/drive/u/1/folders/1fold", "google_drive", { what: "Folder", file: "1fold" }],
  ["https://docs.google.com/document/d/1doc/edit#heading=h.1", "google_docs", { what: "Document", file: "1doc" }],
  ["https://docs.google.com/document/u/0/d/1doc/edit", "google_docs", { what: "Document", file: "1doc" }],
  ["https://docs.google.com/spreadsheets/d/1sheet/edit?gid=0", "google_sheets", { what: "Spreadsheet", file: "1sheet" }],
  ["https://docs.google.com/presentation/d/1slide/edit", "google_slides", { what: "Presentation", file: "1slide" }],
  ["https://www.dropbox.com/s/xyz/logo.zip?dl=0", "dropbox", { what: "File", file: "xyz" }],
  ["https://www.dropbox.com/scl/fi/xyz/logo.zip?rlkey=1", "dropbox", { what: "File", file: "xyz" }],
  ["https://www.dropbox.com/scl/fo/xyz/h?rlkey=1", "dropbox", { what: "Folder", file: "xyz" }],
  ["https://www.dropbox.com/sh/xyz/abc", "dropbox", { what: "Folder", file: "xyz" }],
  ["https://1drv.ms/f/s!Abc", "onedrive", { what: "Folder" }],
  ["https://onedrive.live.com/?id=ROOT%21123", "onedrive", { file: "ROOT!123" }],
  ["https://example.sharepoint.com/:f:/s/Team/Abc", "sharepoint", { what: "Folder" }],
  ["https://example-my.sharepoint.com/:x:/g/personal/Abc", "sharepoint", { what: "Excel sheet" }],
  ["https://www.canva.com/design/DAFabc/view", "canva", { what: "Design", file: "DAFabc" }],
  ["https://www.canva.com/folder/FAFabc", "canva", { what: "Folder", file: "FAFabc" }],
  ["https://xd.adobe.com/view/1111-2222/", "adobe_xd", { what: "Prototype", file: "1111-2222" }],
  ["https://xd.adobe.com/spec/1111-2222/", "adobe_xd", { what: "Design specs", file: "1111-2222" }],
  ["https://www.behance.net/gallery/12345/Brand", "behance", { what: "Project", file: "12345" }],
  ["https://www.behance.net/someone", "behance", {}],
  ["https://staging.example.com/", "web", {}],
  // Only looks like one.
  [`https://figma.com.example.net/file/${K}/A`, "web", {}],
  ["https://notdropbox.com/s/xyz/a", "web", {}],
];

describe("where a link is from", () => {
  it.each(TABLE)("%s", (url, key, meta) => expect(detectSource(url)).toEqual({ key, meta }));
  it("only knows web addresses", () => {
    for (const bad of ["", "figma", "javascript:alert(1)", "file:///etc/passwd", "ftp://example.com"]) expect(detectSource(bad)).toBeNull();
  });
  it("suggests what to save it as", () => {
    expect([TABLE[0]![0], "https://drive.google.com/drive/folders/1", "https://example.com"].map((u) => kindOf(detectSource(u)))).toEqual(["design", "files", "other"]);
  });
  it("knows a staging site, and the name some addresses carry", () => {
    expect(["https://staging.example.com", "https://dev2.example.com/a", "https://example.com/dev"].map((u) => kindOf(detectSource(u), u))).toEqual(["staging", "staging", "other"]);
    expect([`https://www.figma.com/design/${K}/Shop-page-v2?node-id=1-2`, `https://www.figma.com/design/${K}`, "https://www.dropbox.com/s/xyz/logo%20final.zip?dl=0", "https://www.dropbox.com/sh/xyz/abc", "https://example.com/a-b"].map(nameFromAddress)).toEqual(["Shop page v2", "", "logo final.zip", "", ""]);
  });
  it("finds the links in a message that get a card", () => {
    expect(knownLinks(`New one (https://www.figma.com/file/${K}/A). Old: https://example.com, and **https://drive.google.com/drive/folders/1f** twice https://drive.google.com/drive/folders/1f`)).toEqual([`https://www.figma.com/file/${K}/A`, "https://drive.google.com/drive/folders/1f"]);
  });
  it("finds the accounts it can be from", () => {
    const accounts = [{ id: "1", name: "Design", provider: "Figma" }, { id: "2", name: "Office", provider: "Google Workspace" }, { id: "3", name: "Second", provider: "figma" }];
    expect(accountsFor("figma", accounts).map((a) => a.id)).toEqual(["1", "3"]);
    expect(accountsFor("google_docs", accounts).map((a) => a.id)).toEqual(["2"]);
    expect(accountsFor("canva", accounts)).toEqual([]);
    expect(accountsFor("web", accounts)).toEqual([]);
  });
});

type Answer = { status?: number; url?: string; body?: string; bytes?: Buffer };
const web = (answers: Record<string, Answer | Error>, seen: string[] = []): Fetcher => async (url) => {
  seen.push(url);
  const a = Object.entries(answers).find(([start]) => url.startsWith(start))?.[1];
  if (!a) throw Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" });
  if (a instanceof Error) throw a;
  return { status: a.status ?? 200, url: a.url ?? url, headers: { get: () => null }, body: a.body ?? "", bytes: a.bytes };
};

describe("looking at a link", () => {
  it("asks Figma for the name and the picture, and knows a file it doesn't show", async () => {
    const seen: string[] = [];
    const url = `https://www.figma.com/design/${K}/Home`;
    expect(await look(url, web({ "https://www.figma.com/api/oembed": { body: JSON.stringify({ title: "Home", thumbnail_url: "https://img.example/1.png" }) } }, seen))).toEqual({ opens: "ok", note: "", title: "Home", image: "https://img.example/1.png" });
    expect(new URL(seen[0]!).searchParams.get("url")).toBe(url);
    expect((await look(url, web({ "https://www.figma.com/api/oembed": { status: 404 } }))).opens).toBe("private");
  });
  it("reads the name and picture of a page", async () => {
    const page = (head: string) => web({ "https://example.com": { body: `<html><head>${head}</head></html>` } });
    expect(await look("https://example.com/a", page(`<title>T</title><meta property="og:title" content=" The  brand "><meta property="og:image" content="/b.png">`))).toMatchObject({ opens: "ok", title: "The brand", image: "https://example.com/b.png" });
    expect(await look("https://example.com/a", page(`<title>Plain</title><meta property="og:image" content="javascript:x">`))).toMatchObject({ title: "Plain", image: null });
    expect((await look("https://nowhere.example", web({}))).opens).toBe("gone");
  });
  it("tells private from gone", () => {
    const say = (s: SourceKey, a: Answer) => readAnswer(s, { status: a.status ?? 200, url: a.url ?? "https://x.example/", body: a.body ?? "" }).opens;
    expect(say("google_docs", { url: "https://accounts.google.com/v3/signin" })).toBe("private");
    expect(say("google_drive", { status: 401 })).toBe("private");
    expect(say("google_drive", { status: 404 })).toBe("gone");
    expect(say("dropbox", { body: "<title>Dropbox - Error - Simplify your life</title>" })).toBe("gone");
    expect(say("canva", { status: 403 })).toBe("unsure");
    expect(say("web", { status: 503 })).toBe("down");
    expect(say("web", {})).toBe("ok");
  });
  it("never opens an address inside the network", async () => {
    for (const url of ["http://127.0.0.1:5432/", "http://169.254.169.254/latest/meta-data", "http://[::1]/", "http://localhost/"]) {
      const seen = await look(url);
      expect(seen.opens).not.toBe("ok");
      expect(seen.note).toMatch(/private address/);
    }
  });
  it("says broken after two failures, and never about what was private from the start", () => {
    const after = (start: Parameters<typeof nextHealth>[0], ...opens: Parameters<typeof nextHealth>[1][]) => opens.reduce((h, o) => nextHealth(h, o), start).health;
    const [fresh, ok, closed] = (["unknown", "ok", "private"] as const).map((health) => ({ health, healthFailures: 0 })) as [Parameters<typeof nextHealth>[0], Parameters<typeof nextHealth>[0], Parameters<typeof nextHealth>[0]];
    expect(after(fresh, "ok")).toBe("ok");
    expect(after(fresh, "private", "private", "private")).toBe("private");
    expect(after(fresh, "unsure")).toBe("private");
    expect(after(ok, "down")).toBe("ok");
    expect(after(ok, "down", "ok", "down")).toBe("ok");
    expect(after(ok, "down", "down")).toBe("broken");
    expect(after(ok, "private", "private")).toBe("broken");
    expect(after(ok, "unsure", "unsure", "unsure")).toBe("ok");
    expect(after(closed, "down", "down", "down")).toBe("private");
    expect(after(closed, "gone", "gone")).toBe("broken");
    expect(after(ok, "gone", "gone", "ok")).toBe("ok");
  });
});

describe("saved links", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser, dev: CurrentUser, designer: CurrentUser;
  let site: { id: string }, other: { id: string };
  const url = `https://www.figma.com/design/${K}/Homepage`;
  const add = (u: CurrentUser, o: Partial<Parameters<typeof addLink>[1]> = {}) => addLink(u, { siteId: site.id, type: "design", name: "Homepage", url, ...o });
  const mineOnly = (t: typeof inboxItems | typeof notifications) => eq(t.workspaceId, ws.workspace.id);
  const news = async (type: string) => db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.type, `links.${type}`))).orderBy(events.createdAt);

  beforeEach(async () => {
    ws = await setupWorkspace();
    owner = ws.owner.ctx;
    [site, other] = [await addSite(owner, "one.example.com"), await addSite(owner, "two.example.com")];
    dev = (await ws.add("developer")).ctx;
    designer = (await ws.add("designer")).ctx;
  });
  afterEach(() => vi.unstubAllEnvs());

  it("keeps one current design per name and site, whatever the letters, and archives the one before", async () => {
    const a = await add(designer);
    const b = await add(designer, { name: "HOMEPAGE" });
    const elsewhere = await add(designer, { siteId: other.id });
    const brand = await add(designer, { type: "brand" });
    const status = Object.fromEntries((await db.select().from(links).where(eq(links.workspaceId, ws.workspace.id))).map((l) => [l.id, l.status]));
    expect([a, b, elsewhere, brand].map((x) => status[x.link.id])).toEqual(["archived", "current", "current", "current"]);
    await setLinkStatus(designer, a.link.id, "current");
    expect((await getLink(designer, b.link.id)).status).toBe("archived");
    // The same in the database, for whatever forgets to ask.
    await expect(db.update(links).set({ status: "current" }).where(eq(links.id, b.link.id))).rejects.toThrow();
  });

  it("stays right when two people change the current design at the same moment", async () => {
    await Promise.all(Array.from({ length: 5 }, () => add(designer)));
    expect((await listLinks(designer, { siteId: site.id })).filter((l) => l.status === "current")).toHaveLength(1);
    const { link } = await add(designer, { name: "Shop" });
    await Promise.all(Array.from({ length: 5 }, (_, i) => addVersion(designer, link.id, { url: `${url}?v=${i}` })));
    const { history } = await getLink(designer, link.id);
    expect(history.map((v) => v.number)).toEqual([6, 5, 4, 3, 2, 1]);
    expect(history.filter((v) => v.isCurrent)).toHaveLength(1);
  });

  it("numbers versions, keeps the old ones and can go back", async () => {
    const colleague = (await ws.add("designer")).ctx;
    const { link, version } = await add(designer, { note: "First" });
    const v2 = await addVersion(designer, link.id, { url: "https://drive.google.com/drive/folders/1f", note: "New header" });
    expect(await getLink(dev, link.id)).toMatchObject({ source: "google_drive", version: { number: 2, note: "New header" }, versions: 2 });
    const v3 = await addVersion(designer, link.id, { url: `${url}?x=3`, makeCurrent: false });
    expect(v3.version.number).toBe(3);
    expect((await getLink(dev, link.id)).version.number).toBe(2);
    await makeCurrent(designer, version.id);
    expect(await getLink(dev, link.id)).toMatchObject({ source: "figma", version: { number: 1 } });
    expect(v2.version.number).toBe(2);
    // To the other Designers, not to who did it, and not to Developers.
    expect((await news("new_version")).length).toBe(2);
    const inbox = await db.select().from(inboxItems).where(and(mineOnly(inboxItems), eq(inboxItems.kind, "links.new_version")));
    expect(new Set(inbox.map((i) => i.userId))).toEqual(new Set([colleague.id]));
    expect(inbox[0]!.href).toBe(`/sites/${site.id}/links?open=${link.id}`);
    expect(await db.select().from(notifications).where(and(mineOnly(notifications), eq(notifications.channel, "email")))).toHaveLength(2);
  });

  it("asks for a review, and approving makes it current", async () => {
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: site.id, userId: dev.id, responsibility: "design" });
    const { link } = await add(designer);
    const { version } = await addVersion(designer, link.id, { url: `${url}?v=2`, makeCurrent: false });
    await expect(approve(dev, version.id)).rejects.toThrow("Nobody asked");
    await requestReview(designer, version.id);
    await expect(requestReview(designer, version.id)).rejects.toThrow("already");
    expect((await getLink(dev, link.id)).waiting).toBe(2);
    // Whoever looks after the design gets an email: the new version, and the review.
    expect((await db.select().from(notifications).where(and(mineOnly(notifications), eq(notifications.channel, "email")))).map((n) => n.recipient)).toEqual([dev.email.toLowerCase(), dev.email.toLowerCase()]);
    await approve(dev, version.id);
    expect(await getLink(dev, link.id)).toMatchObject({ status: "current", waiting: null, version: { number: 2 } });
    expect(await news("review_done")).toHaveLength(1);
    const fresh = await add(designer, { name: "Cart", status: "in_review" });
    expect((await getLink(dev, fresh.link.id))).toMatchObject({ status: "in_review", waiting: 1 });
    await approve(dev, fresh.version.id);
    expect((await getLink(dev, fresh.link.id)).status).toBe("current");
  });

  it("writes to the work log when asked, without the address of a private link", async () => {
    await add(designer, { logWork: true, note: "All new" });
    await add(designer, { name: "Secret", private: true, logWork: true });
    const rows = await db.select().from(workLogEntries).where(eq(workLogEntries.siteId, site.id));
    expect(rows.map((r) => [r.title, r.type, r.source, r.links.length]).sort()).toEqual([["Homepage v1", "design", "link", 1], ["Secret v1", "design", "link", 0]]);
    expect(rows.every((r) => r.authorId === designer.id)).toBe(true);
  });

  it("shows a private link only to its people, their teams and Owners, and tells only them", async () => {
    const { link } = await add(designer, { private: true });
    expect((await getLink(owner, link.id)).private).toBe(true);
    for (const f of [() => getLink(dev, link.id), () => addVersion(dev, link.id, { url }), () => setPinned(dev, link.id, true)]) await expect(f()).rejects.toThrow("not found");
    expect(await listLinks(dev)).toEqual([]);
    await addVersion(designer, link.id, { url: `${url}?v=2` });
    expect(await news("new_version")).toHaveLength(0);
    expect((await db.select().from(inboxItems).where(mineOnly(inboxItems))).map((i) => i.userId)).toEqual([owner.id]);

    const [team] = await db.insert(teams).values({ workspaceId: ws.workspace.id, name: "Devs" }).returning();
    await db.insert(teamMembers).values({ teamId: team!.id, userId: dev.id, workspaceId: ws.workspace.id });
    await expect(setLinkAccess(designer, link.id, { private: true, userIds: [], teamIds: [team!.id] })).rejects.toThrow("Add yourself");
    await setLinkAccess(designer, link.id, { private: true, userIds: [designer.id], teamIds: [team!.id] });
    expect((await getLink(dev, link.id)).name).toBe("Homepage");
    await setLinkAccess(designer, link.id, { private: false, userIds: [], teamIds: [] });
    expect((await getLink(dev, link.id)).private).toBe(false);
  });

  it("shows a version on the ticket it was made for", async () => {
    const t = await createTicket(owner, { siteId: site.id, type: "design", title: "New header", description: "x" } as Parameters<typeof createTicket>[1]);
    expect((await ticketChoices(designer)).map((c) => c.number)).toEqual([t.number]);
    const { version } = await addLink(designer, { siteId: site.id, type: "design", name: "Homepage", url }, { ticket: t, also: (tx, l, v) => linkToTicket(tx, designer, t.id, { kind: "link", refId: v.id, title: `${l.name} v${v.number}`, href: "/x" }) });
    expect(version.ticketNumber).toBe(t.number);
    expect((await getTicket(owner, t.number)).links.map((l) => l.title)).toEqual(["#one.example.com", "Homepage v1"]);
    // Changing the name keeps what the form didn't have.
    await db.update(links).set({ sourceAccountId: other.id, isPinned: true }).where(eq(links.id, version.linkId));
    await updateLink(designer, version.linkId, { siteId: site.id, type: "design", name: "Home" });
    expect(await getLink(designer, version.linkId)).toMatchObject({ name: "Home", sourceAccountId: other.id, isPinned: true });
    await addVersion(designer, version.linkId, { url: `${url}?v=2` });
    expect((await getLink(designer, version.linkId)).sourceAccountId).toBe(other.id);
    await addVersion(designer, version.linkId, { url: "https://www.canva.com/design/DAFfake/view" });
    expect((await getLink(designer, version.linkId)).sourceAccountId).toBeNull();
  });

  it("follows the sites of people, also for links of the whole workspace", async () => {
    const client = await ws.add("client");
    const all = await add(owner, { siteId: null, type: "brand" });
    const here = await add(owner);
    await add(owner, { siteId: other.id });
    await expect(listLinks(client.ctx)).rejects.toThrow();
    await db.insert(rolePermissions).values([{ workspaceId: ws.workspace.id, roleId: client.ctx.role.id, permission: "links.read" }]);
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: site.id, userId: client.user.id });
    const limited = await reload(client.ctx);
    expect((await listLinks(limited)).map((l) => l.id)).toEqual([here.link.id]);
    await expect(getLink(limited, all.link.id)).rejects.toThrow("not found");
    await expect(updateLink(limited, here.link.id, { siteId: site.id, type: "design", name: "X" })).rejects.toThrow();
    const stranger = (await setupWorkspace()).owner.ctx;
    await expect(getLink(stranger, here.link.id)).rejects.toThrow("not found");
    await expect(addLink(stranger, { siteId: site.id, type: "other", name: "X", url })).rejects.toThrow();
  });

  const never = new AbortController().signal;
  it("looks once a day: broken after two days, back again, and quiet about what is private or when our network fails", async () => {
    const page = "https://brand.example.com/kit";
    const { link } = await add(designer, { type: "brand", name: "Kit", url: page });
    const { link: figma } = await add(designer);
    const ctx = { workspaceId: ws.workspace.id, signal: never };
    const day = (answer: Answer | Error) => checkLinks(ctx, { get: web({ [page]: answer, "https://www.figma.com/api/oembed": { status: 404 } }) });
    const health = async (id: string) => (await db.select().from(links).where(eq(links.id, id)))[0]!;
    await day({ body: "<title>Kit</title>" });
    expect([(await health(link.id)).health, (await health(figma.id)).health]).toEqual(["ok", "private"]);
    await day({ status: 404 });
    expect(await news("stopped_opening")).toHaveLength(0);
    await day({ status: 404 });
    await day({ status: 404 });
    expect(await health(link.id)).toMatchObject({ health: "broken", updatedAt: link.updatedAt });
    expect((await news("stopped_opening")).map((e) => [e.payload.name, e.resolvedAt])).toEqual([["Kit", null]]);
    await day({});
    expect((await news("stopped_opening"))[0]!.resolvedAt).not.toBeNull();
    expect(await news("opens_again")).toHaveLength(1);
    expect((await health(figma.id)).health).toBe("private");
    // A third link, and nothing answers at all.
    await add(designer, { type: "brand", name: "Third", url: "https://third.example.com" });
    await db.update(links).set({ source: "web", health: "ok" }).where(eq(links.id, figma.id));
    await db.update(linkVersions).set({ url: "https://second.example.com" }).where(eq(linkVersions.linkId, figma.id));
    const before = (await health(link.id)).healthCheckedAt;
    expect((await checkLinks(ctx, { get: web({}) })).errors[0]!.message).toContain("network of the server");
    expect((await health(link.id)).healthCheckedAt).toEqual(before);
  });

  it("checks staging sites like the sites, and says so when one is down and when it is back", async () => {
    const page = "https://staging.one.example.com/";
    const { link } = await add(designer, { type: "staging", name: "Staging", url: page });
    const deps = (answer: Answer | Error, network = true) => ({ get: web({ [page]: answer, ...(network && { "https://www.": {} }) }), resolve: async () => ["1.2.3.4"], retryDelayMs: 0, now: () => new Date() });
    const ctx = { workspaceId: ws.workspace.id, signal: never };
    const run = (answer: Answer | Error, network?: boolean) => checkStaging(ctx, (w, urls, signal) => probeAddresses(w, urls, signal, deps(answer, network)));
    const health = async () => (await getLink(dev, link.id)).health;
    // The daily check leaves it alone.
    expect((await checkLinks(ctx, { get: web({}) })).processed).toBe(0);
    await run({ status: 401 });
    expect(await health()).toBe("ok");
    await run(new Error("connect"), false);
    expect(await health()).toBe("ok");
    await run({ status: 503 });
    await run({ status: 503 });
    expect(await health()).toBe("broken");
    expect(await news("staging_down")).toHaveLength(1);
    expect((await db.select().from(inboxItems).where(and(mineOnly(inboxItems), eq(inboxItems.kind, "links.staging_down"))))[0]!.title).toContain("Staging is down");
    await run({ status: 200 });
    expect(await news("staging_up")).toHaveLength(1);
    expect((await news("staging_down"))[0]!.resolvedAt).not.toBeNull();
    // A new address is a new start, and archived ones are left alone.
    await run({ status: 503 });
    await addVersion(designer, link.id, { url: "https://staging2.one.example.com/" });
    expect(await health()).toBe("unknown");
    expect((await news("staging_down")).every((e) => e.resolvedAt)).toBe(true);
    await setLinkStatus(designer, link.id, "archived");
    expect((await run({ status: 200 })).processed).toBe(0);
  });

  const png = async () => new Blob([new Uint8Array(await sharp({ create: { width: 40, height: 30, channels: 3, background: "red" } }).png().toBuffer())]).stream() as never;
  it("keeps pictures with the link they belong to", async () => {
    const after = await uploadLinkFile(designer, "after", "after.png", await png());
    expect(await getLinkFile(dev, after.id)).toBeNull();
    await expect(add(dev, { after: after.id })).rejects.toThrow("not there any more");
    const { link } = await add(designer, { after: after.id, private: true });
    expect((await getLink(designer, link.id)).history[0]!.after).toBe(after.id);
    expect(await getLinkFile(dev, after.id)).toBeNull();
    expect((await getLinkFile(owner, after.id))?.id).toBe(after.id);
    await expect(uploadLinkFile(designer, "after", "a.pdf", new Blob(["%PDF-1.4 x"]).stream() as never)).rejects.toThrow("picture");
    const waiting = await uploadLinkFile(designer, "before", "b.png", await png());
    expect((await cleanupLinkFiles(ws.workspace.id)).processed).toBe(0);
    expect((await cleanupLinkFiles(ws.workspace.id, new Date(Date.now() + 2 * 86_400_000))).processed).toBe(1);
    expect((await db.select({ id: linkFiles.id }).from(linkFiles)).map((f) => f.id)).not.toContain(waiting.id);
  });

  it("looks a pasted address up, and draws its picture again", async () => {
    const picture = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "blue" } }).png().toBuffer();
    const get = web({ "https://www.figma.com/api/oembed": { body: JSON.stringify({ title: "Home", thumbnail_url: "https://img.example/1.png" }) }, "https://img.example": { bytes: picture } });
    const seen = await previewLink(designer, url, { get });
    expect(seen).toMatchObject({ source: "figma", type: "design", title: "Home", opens: "ok" });
    const { link } = await add(designer, { thumb: seen.thumb });
    expect((await getLink(dev, link.id)).thumb).toBe(seen.thumb);
    const [file] = await db.select().from(linkFiles).where(eq(linkFiles.id, seen.thumb!));
    expect(file!.mime).toBe("image/webp");
    const next = await previewLink(designer, url, { get });
    // Every version has its own, and the link shows the one of the current version.
    const { version } = await addVersion(designer, link.id, { url, thumb: next.thumb, makeCurrent: false });
    expect((await getLink(dev, link.id)).thumb).toBe(seen.thumb);
    await makeCurrent(designer, version.id);
    expect((await getLink(dev, link.id)).thumb).toBe(next.thumb);
    await expect(previewLink(designer, "javascript:alert(1)", { get })).rejects.toThrow();
  });

  it("brings in the named versions of Figma, once, and only with a token", async () => {
    const { link } = await add(designer);
    const get = web({ [`https://api.figma.com/v1/files/${K}/versions`]: { body: JSON.stringify({ versions: [{ id: "3", created_at: "2026-12-03T10:00:00Z", label: "Final", description: "Ready", user: { handle: "Someone" } }, { id: "2", created_at: "2026-12-02T10:00:00Z", label: null, description: null }, { id: "1", created_at: "2026-12-01T10:00:00Z", label: "Draft", description: "" }] }) } });
    vi.stubEnv("FIGMA_TOKEN", "");
    await expect(importFigmaVersions(designer, link.id, get)).rejects.toThrow("FIGMA_TOKEN");
    vi.stubEnv("FIGMA_TOKEN", "fake-token");
    expect(await importFigmaVersions(designer, link.id, get)).toEqual({ added: 2 });
    expect(await importFigmaVersions(designer, link.id, get)).toEqual({ added: 0 });
    const { history } = await getLink(designer, link.id);
    expect(history.map((v) => [v.number, v.note.split("\n")[0], v.isCurrent])).toEqual([[3, "Final", false], [2, "Draft", false], [1, "", true]]);
    expect(history[0]!.url).toContain("version-id=3");
  });

  it("the migration only adds", () => {
    const text = readFileSync(new URL("../drizzle/0023_links.sql", import.meta.url), "utf8");
    expect(text).not.toMatch(/\bDROP\b|RENAME|SET NOT NULL|ALTER COLUMN/);
    expect(linkVersions).toBeDefined();
  });
});
