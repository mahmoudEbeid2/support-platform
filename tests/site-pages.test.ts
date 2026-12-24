import { describe, expect, it } from "vitest";
import { dnsAnswer, dnsRows, expiryAnswer, missingAnswer, onlineAnswer } from "@/modules/monitoring/answers";
import { expiryDates, renewsItself } from "@/modules/monitoring/next-expiry";
import { quickLinks } from "@/modules/monitoring/quick-links";
import { listSiteDates, saveRenewal } from "@/modules/monitoring/renewals";
import { siteLook, shortReason } from "@/modules/monitoring/site-status";
import { getSitesList } from "@/modules/monitoring/sites-list";
import { db } from "@/core/db/client";
import { can } from "@/core/permissions/can";
import { siteAccess, siteLinks } from "@/core/sites/schema";
import { domainInfo, sslInfo } from "@/modules/monitoring/schema";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const DAY = 86_400_000;
const now = new Date("2026-12-24T10:00:00Z");
const inDays = (n: number) => new Date(now.getTime() + n * DAY);

describe("what expires next", () => {
  it("puts the nearest date first and leaves out what has none", () => {
    const list = expiryDates([
      { kind: "domain", expiresAt: inDays(40) }, { kind: "ssl", expiresAt: null }, { kind: "hosting", name: "Plan", expiresAt: inDays(-2) }, { kind: "other", name: "Backup storage", expiresAt: inDays(5) },
    ], now);
    expect(list.map((d) => [d.label, d.days])).toEqual([["Hosting", -2], ["Backup storage", 5], ["Domain", 40]]);
    expect(expiryDates([], now)).toEqual([]);
  });

  it("knows who renews certificates by itself", () => {
    expect(renewsItself("Let's Encrypt, E7")).toBe("Let's Encrypt");
    expect(renewsItself("Sectigo Limited")).toBeNull();
    expect(renewsItself(null)).toBeNull();
  });

  it("looks at the domain, the certificate and the renewals of the site itself", async () => {
    const ws = await setupWorkspace();
    const owner = ws.owner.ctx;
    const [a, b] = [await addSite(owner, `${unique("a")}.com`), await addSite(owner, `${unique("b")}.com`)];
    const base = { workspaceId: ws.workspace.id };
    await db.insert(domainInfo).values({ ...base, siteId: a.id, domain: a.registrableDomain, expiresAt: inDays(20), source: "rdap" });
    await db.insert(sslInfo).values({ ...base, siteId: a.id, validTo: inDays(50), isValid: true });
    const renewal = { kind: "hosting" as const, name: "Hosting plan", cost: "", currency: "", ownerId: "", notes: "" };
    await saveRenewal(owner, null, { ...renewal, siteId: a.id, renewsAt: "2026-12-30" });
    await saveRenewal(owner, null, { ...renewal, siteId: "", renewsAt: "2026-12-25" });
    const list = async (user = owner) => (await getSitesList(user, now)).sites;
    const row = (await list()).find((s) => s.id === a.id)!;
    expect(row.next).toEqual({ label: "Hosting", days: 6 });
    expect((await list()).find((s) => s.id === b.id)!.next).toBeNull();
    expect(await listSiteDates(owner, b.id)).toEqual([]);
    expect(await listSiteDates((await setupWorkspace()).owner.ctx)).toEqual([]);
  });
});

it("shows the team and the links only to people who see the internal data", async () => {
  const ws = await setupWorkspace();
  const owner = ws.owner.ctx;
  const site = await addSite(owner, `${unique("team")}.com`);
  const designer = await ws.add("designer");
  const base = { workspaceId: ws.workspace.id, siteId: site.id };
  await db.insert(siteAccess).values({ ...base, userId: designer.ctx.id });
  await db.insert(siteLinks).values({ ...base, type: "technical", label: "cPanel", url: "https://panel.example.com" });
  const row = async (user: typeof owner) => (await getSitesList(user, now)).sites[0]!;
  expect(await row(owner)).toMatchObject({ team: [{ id: designer.ctx.id }], links: { panel: "https://panel.example.com" } });
  const limited = await reload(designer.ctx);
  const seen = await row(limited);
  expect(seen.team !== null).toBe(can(limited, "core.sites.internal", { siteId: site.id }));
  expect(seen.links !== null).toBe(seen.team !== null);
});

it("finds wp-admin and the hosting panel", () => {
  const site = { url: "https://example.com/shop/", platform: "wordpress" as const, links: [], payUrl: "https://pay.example.com/" };
  expect(quickLinks(site)).toEqual({ admin: "https://example.com/wp-admin/", panel: "https://pay.example.com/" });
  expect(quickLinks({ ...site, platform: "other", payUrl: null })).toEqual({ admin: null, panel: null });
  expect(quickLinks({ ...site, links: [{ label: "Login", url: "https://example.com/cms/wp-admin/" }, { label: "Hosting", url: "https://h.example.com/" }] })).toEqual({ admin: "https://example.com/cms/wp-admin/", panel: "https://h.example.com/" });
});

describe("the reason under the badge", () => {
  const p = (o: object) => ({ kind: "woo", tone: "bad" as const, group: "other" as const, short: "Products are missing", cause: "Vaccines: 24 → 9 products", about: null, ...o });
  const reason = (problems: ReturnType<typeof p>[], state = "up", renewAt: string | null = "Exabytes") => shortReason(siteLook("live", state, problems), problems, renewAt);
  it("says what happened or what to do", () => {
    expect(reason([])).toBeNull();
    expect(reason([], "unknown")).toBeNull();
    expect(reason([p({})])).toBe("Vaccines: 24 → 9 products");
    const domain = p({ kind: "expiry_urgent", group: "expiry", about: "domain", short: "Domain expires in 5 days", cause: "" });
    expect(reason([domain])).toBe("Renew at Exabytes");
    expect(reason([domain, p({ tone: "warn" })])).toBe("Renew at Exabytes, and 1 more problem");
    expect(reason([domain], "up", null)).toBeNull();
    expect(reason([p({ kind: "noindex", cause: "The site is hidden from Google: robots.txt closes the whole site" })])).toBe("Robots.txt closes the whole site");
    expect(reason([p({ kind: "slow", tone: "warn", cause: "The homepage took 6.2s (limit 5s)" })])).toBe("The homepage took 6.2s (limit 5s)");
    expect(reason([p({ group: "down", cause: "Server error (HTTP 500)" })])).toBe("Server error (HTTP 500)");
  });
});

describe("answers", () => {
  const problem = (kind: string, tone: "bad" | "warn") => ({ kind, tone });
  it("is it online?", () => {
    const say = (status: Parameters<typeof onlineAnswer>[0]["status"], problems: ReturnType<typeof problem>[] = [], downFor: number | null = null) => onlineAnswer({ status, downFor, problems });
    expect(say("down", [], 25 * 60_000)).toEqual({ text: "Down for 25 min", tone: "bad" });
    expect(say("up").tone).toBe("ok");
    // Hidden from Google is critical, but the site answers.
    expect(say("critical", [problem("noindex", "bad")]).tone).toBe("ok");
    expect(say("critical", [problem("noindex", "bad"), problem("slow", "warn")])).toEqual({ text: "Yes, but it is slow", tone: "warn" });
    expect([say("paused").tone, say("unknown").tone, say("blocked").tone]).toEqual(["off", "off", "warn"]);
  });
  it("what expires next?", () => {
    const say = (days: number) => expiryAnswer(expiryDates([{ kind: "domain", expiresAt: inDays(days) }], now));
    expect([say(1), say(20), say(31), say(-2)]).toEqual([
      { text: "Domain in 1 day", tone: "bad" }, { text: "Domain in 20 days", tone: "warn" }, { text: "Domain in 31 days", tone: "ok" }, { text: "Domain expired 2 days ago", tone: "bad" },
    ]);
    expect(expiryAnswer([]).tone).toBe("off");
  });
  it("anything missing?", () => {
    const sitemap = { url: null, seen: null, baselineAt: null, broken: null, changed: false, missingSince: null } as Parameters<typeof missingAnswer>[0]["sitemap"];
    const seen = (missingCount: number) => ({ count: 50, missingCount, missing: [], takenAt: now });
    const cat = (dropped: boolean) => ({ id: 1, name: "Vaccines", normal: 24, now: 9, dropped });
    const woo = (dropped: boolean) => ({ seen: { total: 9, available: true, dropped: [], takenAt: now }, baselineAt: null, changed: dropped, since: inDays(-1), normalTotal: 24, categories: [cat(dropped)] });
    expect(missingAnswer({ sitemap, woo: null }, [], now)).toEqual({ text: "Not checked yet", tone: "off" });
    expect(missingAnswer({ sitemap: { ...sitemap, seen: seen(0) }, woo: woo(false) }, [], now)).toEqual({ text: "Nothing missing", tone: "ok" });
    expect(missingAnswer({ sitemap: { ...sitemap, seen: seen(2), missingSince: new Date(now.getTime() - 5 * 3_600_000) }, woo: null }, [problem("sitemap_pages", "warn")], now)).toEqual({ text: "2 pages missing, for 5 h", tone: "warn" });
    expect(missingAnswer({ sitemap: { ...sitemap, seen: seen(1) }, woo: woo(true) }, [problem("woo", "bad")], now)).toEqual({ text: "1 page missing, 1 category lost products, for 1 day", tone: "bad" });
    expect(missingAnswer({ sitemap: { ...sitemap, seen: seen(0), broken: "x" }, woo: null }, [], now).tone).toBe("warn");
  });
  it("DNS & email", () => {
    const normal = { a: ["192.0.2.1"], mx: ["10 mail.example.com"], locked: true };
    expect(dnsAnswer(dnsRows(normal, normal), [])).toEqual({ text: "Same as normal", tone: "ok" });
    expect(dnsAnswer(dnsRows(normal, { ...normal, mx: ["10 other.example.com"] }), [problem("dns_mx", "warn")])).toEqual({ text: "Email (MX) changed", tone: "warn" });
    expect(dnsAnswer(dnsRows(normal, { a: ["192.0.2.2"], mx: [], locked: false }), []).text).toBe("3 records changed");
    expect(dnsAnswer(dnsRows(null, null), []).tone).toBe("off");
    // A repeated record is shown once, and isn't a change.
    const repeated = dnsRows({ a: ["192.0.2.1"] }, { a: ["192.0.2.1", "192.0.2.1"] })[0]!;
    expect([repeated.now, repeated.changed]).toEqual([["192.0.2.1"], false]);
  });
});
