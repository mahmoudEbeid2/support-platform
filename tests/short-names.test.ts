import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { ogSiteName } from "@/core/html/title";
import type { FetchResult } from "@/core/http/safe-fetch";
import { groupOldReady, groupReady } from "@/core/inbox/group";
import { inboxItems } from "@/core/inbox/schema";
import { addToInbox, getInbox, markRead } from "@/core/inbox/service";
import type { Discovery } from "@/core/sites/discovery";
import { shortenNames } from "@/core/sites/names";
import { sites } from "@/core/sites/schema";
import { renameSite } from "@/core/sites/service";
import { shortName } from "@/core/sites/short-name";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

it.each([
  ["Addvet – Veterinary Pharmaceuticals Manufacturer in Jordan", null, "addvet.com", "Addvet"],
  ["Home | Eurovet", null, "eurovet.com.tr", "Eurovet"],
  ["Buy vitamins online - Eurovet", null, "eurovet.com.tr", "Eurovet"],
  ["Harvien: vitamins for horses", null, "harvien.com.tr", "Harvien"],
  ["Coca-Cola", null, "coca-cola.com", "Coca-Cola"],
  ["Ana Sayfa", null, "ozdemir.com.tr", "Ozdemir"],
  ["The best veterinary products for your farm and your animals", null, "vet-farm.com", "Vet Farm"],
  ["أدفت – أدوية بيطرية", null, "addvet.com", "أدفت"],
  ["Something else", "Addvet", "x.com", "Addvet"],
  ["Addvet · Jordan", "Home", "addvet.com", "Addvet"],
  [null, null, "shop.addvet.co.uk", "Addvet"],
  ["", "", "addvet.com", "Addvet"],
])("%s (%s) on %s is %s", (title, siteName, domain, name) => expect(shortName({ title, siteName, domain })).toBe(name));

it("reads how a site calls itself", () => {
  expect(ogSiteName(`<meta property="og:title" content="X"><meta content='Addvet &amp; Co' property="og:site_name">`)).toBe("Addvet &amp; Co");
  expect(ogSiteName(`<META NAME=og:site_name CONTENT=Addvet>`)).toBe("Addvet");
  expect(ogSiteName("<title>x</title>")).toBe("");
});

describe("names that are there already", () => {
  const TITLE = "Addvet – Veterinary Pharmaceuticals Manufacturer in Jordan";
  const found = (domain: string, title: string) => ({ at: new Date().toISOString(), reachable: true, httpStatus: 200, url: `https://${domain}/`, finalHost: domain, title, platform: null, hasWoocommerce: false, sitemapUrl: null, domainExpiresAt: null, sslValidTo: null, warnings: [] }) satisfies Discovery;

  it("get short when they are the title, and stay when a person chose them", async () => {
    const ws = await setupWorkspace();
    const owner = ws.owner.ctx;
    const add = async (name: string, title: string) => {
      const domain = `${unique("s")}.com`;
      const s = await addSite(owner, domain, { name });
      await db.update(sites).set({ discovery: found(domain, title) }).where(eq(sites.id, s.id));
      return s;
    };
    const [long, own, typed, og] = [await add(TITLE, TITLE), await add("My shop", TITLE), await add("x", TITLE), await add(TITLE, TITLE)];
    await renameSite(owner, typed.id, TITLE);
    let asked = 0;
    const get = async (url: string): Promise<FetchResult> => {
      asked++;
      if (!url.includes(og.domain)) throw new Error("no answer");
      return { status: 200, url, headers: new Headers(), body: `<meta property="og:site_name" content="Addvet Jordan">` };
    };
    const name = async (id: string) => (await db.select().from(sites).where(eq(sites.id, id)))[0]!;
    expect(await shortenNames(get, ws.workspace.id)).toBe(2);
    expect((await name(long.id)).name).toBe("Addvet");
    expect((await name(long.id)).discovery!.title).toBe(TITLE);
    expect((await name(og.id)).name).toBe("Addvet Jordan");
    expect((await name(own.id)).name).toBe("My shop");
    expect((await name(typed.id)).name).toBe(TITLE);
    // Nothing is left for the next start.
    expect(await shortenNames(get, ws.workspace.id)).toBe(0);
    expect(asked).toBe(2);
    await expect(renameSite(owner, long.id, " ")).rejects.toThrow("Enter a name");
    await expect(renameSite((await ws.add("designer")).ctx, long.id, "No")).rejects.toThrow();
  });
});

it("one notification says that the data of several sites is ready", async () => {
  const ws = await setupWorkspace();
  const user = await reload(ws.owner.ctx);
  const ready = async (name: string) => {
    const site = await addSite(user, `${unique("r")}.com`, { name });
    await addToInbox(db, [{ workspaceId: ws.workspace.id, userId: user.id, permission: "core.sites.read", kind: "site_ready", category: "system", siteId: site.id, title: "Site data ready", body: "All there.", href: `/sites/${site.id}` }]);
  };
  const group = () => db.transaction((tx) => groupReady(tx, ws.workspace.id, user.id));
  await ready("One");
  await group();
  expect((await getInbox(user)).items).toMatchObject([{ title: "Site data ready" }]);
  for (const n of ["Two", "Three", "Four"]) await ready(n);
  await groupOldReady();
  expect(await getInbox(user)).toMatchObject({ unread: 1 });
  expect((await getInbox(user)).items[0]).toMatchObject({ title: "Data ready for 4 sites", body: "Two, Three, Four and 1 more.", href: "/sites", unread: true });
  await ready("Five");
  await group();
  expect((await getInbox(user)).items[0]).toMatchObject({ title: "Data ready for 5 sites", body: "Five and 4 more." });
  // A read one is over: the next starts from one.
  await markRead(user, "all");
  await ready("Six");
  await group();
  expect((await getInbox(user)).items[0]).toMatchObject({ title: "Site data ready", unread: true });
  expect(await db.select().from(inboxItems).where(eq(inboxItems.userId, user.id))).toHaveLength(6);
});
