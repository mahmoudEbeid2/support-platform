import { describe, expect, it } from "vitest";
import { expiryDates, renewsItself } from "@/modules/monitoring/next-expiry";
import { quickLinks } from "@/modules/monitoring/quick-links";
import { listSiteDates, saveRenewal } from "@/modules/monitoring/renewals";
import { siteLook, shortReason } from "@/modules/monitoring/site-status";
import { getSitesList } from "@/modules/monitoring/sites-list";
import { db } from "@/core/db/client";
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
  const { can } = await import("@/core/permissions/can");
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
  const reason = (problems: ReturnType<typeof p>[], state = "up", renewAt: string | null = "Exabytes") => shortReason(siteLook(false, state, problems), problems, renewAt);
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
