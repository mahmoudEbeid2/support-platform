import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { saveClient } from "@/core/clients/service";
import { db } from "@/core/db/client";
import { ackEvent, listOpenEvents } from "@/core/events/inbox";
import { events } from "@/core/events/schema";
import { SETTING_KEYS } from "@/modules/monitoring/checks/meta";
import { daysLeft } from "@/modules/monitoring/expiry";
import { saveWhereWePay } from "@/modules/monitoring/providers/service";
import {
  archiveRenewal, getRenewal, getSiteRenewals, listRenewals, markRenewed, renewalOptions, saveManualExpiry, saveRenewal,
} from "@/modules/monitoring/renewals";
import { baselines, domainInfo, incidents, siteCheckSettings, siteProviders, sslInfo } from "@/modules/monitoring/schema";
import { acceptChange, listMonitoring, saveSiteChecks, type SiteChecksInput } from "@/modules/monitoring/service";
import { addSite, reload, setupWorkspace, unique } from "./helpers";
import { DAY, hourlyWorld } from "./hourly-helpers";

let w: Awaited<ReturnType<typeof hourlyWorld>>;
beforeEach(async () => {
  w = await hourlyWorld();
});

type Info = Partial<typeof domainInfo.$inferInsert>;
const setInfo = async (site: { id: string; registrableDomain: string }, v: Info) => {
  const values = {
    siteId: site.id, workspaceId: w.ws.workspace.id, domain: site.registrableDomain, source: "rdap" as const,
    statuses: ["clientTransferProhibited"], transferLocked: true, nameservers: ["ns1.a.com", "ns2.a.com"], rawCachedAt: w.clock, ...v,
  };
  await db.insert(domainInfo).values(values).onConflictDoUpdate({ target: domainInfo.siteId, set: { rawCachedAt: w.clock, ...v } });
};
const inDays = (n: number) => new Date(w.clock.getTime() + n * DAY);
const newSite = (extra = {}) => addSite(w.owner, `${unique("s")}.com`, extra);
const open = async (siteId: string) =>
  (await db.select().from(incidents).where(eq(incidents.siteId, siteId))).filter((i) => !i.resolvedAt).map((i) => i.kind);
const renewal = (o = {}) => ({ kind: "hosting" as const, name: "Hosting", renewsAt: "2027-01-10", cost: "49.90", currency: "usd", ownerId: "", siteId: "", notes: "", ...o });

describe("days left", () => {
  const now = new Date("2026-12-23T10:00:00Z");
  it.each([[0.5, 1], [1, 1], [1.1, 2], [-0.5, 0], [-1, -1], [-2.5, -2]])("%d days is %d", (n, expected) => {
    expect(daysLeft(new Date(now.getTime() + n * DAY), now)).toBe(expected);
  });
});

describe("domain expiry", () => {
  // It runs the hourly job 42 times.
  it("alerts once per threshold, then daily, then says it was renewed", { timeout: 60_000 }, async () => {
    const site = await newSite();
    await setInfo(site, { expiresAt: inDays(61) });
    const steps: (number | undefined)[] = [];
    let seen = 0;
    // Before, on and after each threshold.
    const start = w.clock;
    for (const left of [61, 60, 59, 31, 30, 29, 15, 14, 13, 8, 7, 6, 4, 3, 2, 1, 0, -1, -2, -3]) {
      w.clock = new Date(start.getTime() + (61 - left) * DAY);
      await w.run();
      await w.run();
      const all = await w.events();
      steps.push(...all.slice(seen).map((e) => e.payload.daysLeft as number));
      seen = all.length;
    }
    expect(steps).toEqual([60, 30, 14, 7, 3, 1, 0, -1, -2, -3]);
    expect(await open(site.id)).toEqual(["expiry_domain"]);
    // Only the latest one waits in the open list.
    expect(await listOpenEvents(w.owner, "monitoring")).toHaveLength(1);

    await setInfo(site, { expiresAt: inDays(365) });
    await w.run();
    await w.run();
    expect((await w.types()).slice(seen)).toEqual(["expiry_renewed"]);
    expect(await open(site.id)).toEqual([]);
    expect(await listOpenEvents(w.owner, "monitoring")).toEqual([]);
    const all = await w.rendered();
    expect(all[0]).toMatchObject({ title: `🟡 Domain ${site.domain} expires in 60 days`, lines: [expect.stringMatching(/^Expires: 22 Feb \d\d:\d\d 2027$/), "Source: RDAP"] });
    expect(all[0]!.actions.map((a) => a.label)).toEqual(["Open site", "Upcoming renewals"]);
    expect(all[3]!.title).toBe(`🔴 Domain ${site.domain} expires in 7 days`);
    expect(all[7]!.title).toBe(`🔴 Domain ${site.domain} expired 1 day ago`);
    expect(all.at(-1)!.title).toBe(`✅ Renewed: Domain ${site.domain}`);
  });

  it("says exactly where to renew, without the login", async () => {
    const root = `${unique("w")}.com`;
    const [site, shop] = [await addSite(w.owner, root), await addSite(w.owner, `a-shop.${root}`)];
    await setInfo(site, { expiresAt: inDays(5) });
    await db.insert(siteProviders).values({
      siteId: site.id, workspaceId: w.ws.workspace.id, domain: root, host: root, registrar: "Natro", registrarRaw: "Çizgi Telekomünikasyon A.Ş.", reseller: "Small Agency",
    });
    const alert = async () => (await w.rendered()).at(-1)!;
    await w.run();
    expect((await alert()).lines.slice(2)).toEqual(["Registrar: Natro, via Small Agency (reseller)", "Renew here: https://www.natro.com"]);
    expect((await alert()).actions[0]).toEqual({ label: "Renew the domain", href: "https://www.natro.com" });

    // Another site of the domain knows where we pay. That link wins.
    await saveWhereWePay(w.owner, shop.id, { at: "Hostinger – client account", login: "team@example.com", url: "https://hpanel.example.com/", notes: "Ask Sara" });
    w.later(3);
    await w.run();
    expect((await alert()).lines.slice(2)).toEqual(["Registrar: Natro, via Small Agency (reseller)", "We pay at: Hostinger – client account", "Renew here: https://hpanel.example.com/"]);
    expect((await alert()).actions.map((a) => a.label)).toEqual(["Renew the domain", "Open site", "Upcoming renewals"]);
    expect((await alert()).actions[0]!.href).toBe("https://hpanel.example.com/");
    expect(JSON.stringify(await w.events())).not.toMatch(/team@example\.com|Ask Sara/);
  });

  it("sends only the nearest threshold for a new site, and stops the daily alert after Acknowledge", async () => {
    const site = await newSite();
    await setInfo(site, { expiresAt: inDays(5) });
    await w.run();
    expect((await w.events()).map((e) => e.dedupeKey)).toEqual([expect.stringMatching(/:7$/)]);
    w.later(6);
    await w.run();
    expect(await w.types()).toHaveLength(2);
    await ackEvent(w.owner, (await w.events()).at(-1)!.id);
    w.later(1);
    await w.run();
    expect(await w.types()).toHaveLength(2);
    // Still open until it is renewed.
    expect(await listOpenEvents(w.owner, "monitoring")).toMatchObject([{ canAck: false }]);
  });

  it("uses the manual date when there is no lookup result, and a source change isn't a renewal", async () => {
    const site = await newSite();
    await setInfo(site, { expiresAt: null, source: null, rawCachedAt: null, nameservers: [], transferLocked: null, error: "refused" });
    await saveManualExpiry(w.owner, site.id, "2027-01-02");
    await w.run();
    expect((await w.events())[0]!.payload).toMatchObject({ source: "manual", daysLeft: 10 });
    expect((await getSiteRenewals(w.owner, site.id)).expiry).toMatchObject({ source: "manual" });
    await setInfo(site, { expiresAt: inDays(300), source: "whois", error: null });
    await w.run();
    expect(await w.types()).toEqual(["expiry_soon"]);
    expect(await listOpenEvents(w.owner, "monitoring")).toEqual([]);
  });

  it("alerts once for a domain with several sites", async () => {
    const root = `${unique("r")}.com`;
    const shop = await addSite(w.owner, `a-shop.${root}`);
    const main = await addSite(w.owner, root);
    for (const s of [shop, main]) await setInfo(s, { expiresAt: inDays(3), statuses: ["clientHold"] });
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:domain_status", "expiry_urgent:domain"]);
    expect(new Set((await w.events()).map((e) => e.siteId))).toEqual(new Set([main.id]));
    expect((await listRenewals(w.owner, { kind: "domain" })).map((r) => r.site?.id)).toEqual([main.id]);
  });
});

describe("domain changes", () => {
  it.each(["clientHold", "serverHold", "redemptionPeriod", "pendingDelete", "suspended (Suspended)"])("%s is critical until it is gone", async (status) => {
    const site = await newSite();
    await setInfo(site, { statuses: [status] });
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:domain_status"]);
    expect((await w.events())[0]).toMatchObject({ severity: "critical", payload: { cause: `the registry status is ${status}` } });
    await setInfo(site, { statuses: ["ok"] });
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:domain_status", "check_recovered:domain_status"]);
  });

  it("warns when the transfer lock goes and when the nameservers change", async () => {
    const site = await newSite();
    await setInfo(site, {});
    await w.run();
    expect(await w.alerts()).toEqual([]);
    await setInfo(site, { transferLocked: false, nameservers: ["ns1.b.com", "ns2.b.com"] });
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_failing:domain_lock", "check_failing:domain_ns"]);
    expect((await w.events())[1]!.payload.cause).toBe("changed: ns1.a.com, ns2.a.com → ns1.b.com, ns2.b.com");
    // Back to normal without anyone's help.
    await setInfo(site, { transferLocked: true, nameservers: ["ns1.a.com", "ns2.a.com"] });
    await w.run();
    expect(await open(site.id)).toEqual([]);
  });

  it("doesn't mind a domain that never had a lock, and learns a new lock", async () => {
    const site = await newSite();
    await setInfo(site, { transferLocked: false });
    await w.run();
    await setInfo(site, { transferLocked: true });
    await w.run();
    expect(await w.alerts()).toEqual([]);
    await setInfo(site, { transferLocked: false });
    await w.run();
    expect(await w.alerts()).toEqual(["check_failing:domain_lock"]);
  });
});

describe("DNS records", () => {
  it("warns with old → new, and Intentional change accepts the new ones", async () => {
    const site = await newSite();
    await w.run();
    w.a = ["2.2.2.2"];
    w.mx = [];
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_failing:dns_a", "check_failing:dns_mx"]);
    const [a, mx] = await w.rendered();
    expect(a!.lines[0]).toBe("Check: A record — changed: 1.1.1.1 → 2.2.2.2");
    expect(mx!.lines[0]).toBe("Check: MX record — changed: 10 mail.example.com → none");
    expect(a!.actions[1]).toEqual({ label: "Intentional change?", href: `https://support.test/sites/${site.id}/renewals#dns` });

    await expect(acceptChange((await w.ws.add("client")).ctx, site.id, "dns")).rejects.toThrow("permission");
    await acceptChange(w.owner, site.id, "dns");
    expect(await open(site.id)).toEqual([]);
    expect(await listOpenEvents(w.owner, "monitoring")).toEqual([]);
    expect((await w.events()).every((e) => e.ackedBy === w.owner.id)).toBe(true);
    const [base] = await db.select().from(baselines).where(eq(baselines.siteId, site.id));
    expect(base).toMatchObject({ setBy: w.owner.id, data: { a: ["2.2.2.2"], mx: [] } });
    await w.run();
    expect(await w.types()).toHaveLength(2);
    await expect(acceptChange(w.owner, site.id, "dns")).rejects.toThrow("no change");
    const log = await db.select().from(activityLog).where(eq(activityLog.targetId, site.id)).orderBy(activityLog.createdAt);
    expect(log.map((l) => l.action)).toContain("monitoring.accept_change");
  });

  it("doesn't take a repeated record for a change, also in an old baseline", async () => {
    const site = await newSite();
    w.a = ["1.1.1.1"];
    await w.run();
    await db.update(baselines).set({ data: { host: site.domain, a: ["1.1.1.1", "1.1.1.1"] } }).where(eq(baselines.siteId, site.id));
    await w.run();
    w.a = ["1.1.1.1", "1.1.1.1"];
    await w.run();
    expect(await open(site.id)).toEqual([]);
    const { dns } = await getSiteRenewals(w.owner, site.id);
    expect([dns.normal?.a, dns.seen?.a]).toEqual([["1.1.1.1"], ["1.1.1.1"]]);
  });
  it("ignores failed lookups and rotating addresses", async () => {
    await newSite();
    await w.run();
    w.a = Object.assign(new Error("x"), { code: "ESERVFAIL" });
    w.mx = Object.assign(new Error("x"), { code: "ETIMEOUT" });
    await w.run();
    let n = 0;
    w.a = () => [`9.9.9.${n++}`];
    await w.run();
    expect(await w.alerts()).toEqual([]);
  });
});

describe("SSL", () => {
  const cert = (o = {}) => ({ validFrom: new Date("2026-01-01"), validTo: new Date("2027-12-01"), issuer: "Test CA", invalid: null, ...o });

  it.each(["it has expired", "it belongs to another domain", "its chain is incomplete"])("is critical when %s", async (invalid) => {
    const site = await newSite();
    w.cert = cert({ invalid });
    await w.run();
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:ssl"]);
    expect((await w.events())[0]!.payload.cause).toBe(`the certificate of ${site.domain} is not valid: ${invalid}`);
    w.cert = cert();
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:ssl", "check_recovered:ssl"]);
    expect((await db.select().from(sslInfo).where(eq(sslInfo.siteId, site.id)))[0]).toMatchObject({ isValid: true, issuer: "Test CA", error: null });
  });

  it("doesn't call a server that doesn't answer an invalid certificate", async () => {
    const site = await newSite();
    await w.run();
    w.cert = new Error("ECONNREFUSED");
    await w.run();
    expect(await w.alerts()).toEqual([]);
    expect((await db.select().from(sslInfo).where(eq(sslInfo.siteId, site.id)))[0]).toMatchObject({ isValid: true, error: "ECONNREFUSED", validTo: new Date("2027-12-01") });
  });

  it("stays quiet while short certificates renew by themselves, and warns when they don't", async () => {
    await newSite();
    const auto = () => cert({ validFrom: w.clock, validTo: inDays(90) });
    w.cert = auto();
    for (const days of [0, 29, 1, 1, 29, 1, 1]) {
      w.later(days);
      await w.run();
    }
    w.cert = auto();
    await w.run();
    expect(await w.types()).toEqual([]);
    w.later(77);
    await w.run();
    expect((await w.events()).map((e) => e.payload.daysLeft)).toEqual([13]);
    w.cert = auto();
    await w.run();
    expect(await w.types()).toEqual(["expiry_soon", "expiry_renewed"]);
  });

  it("uses every threshold for a one-year certificate", async () => {
    await newSite();
    w.cert = cert({ validFrom: inDays(-300), validTo: inDays(60) });
    await w.run();
    expect((await w.events()).map((e) => e.payload.daysLeft)).toEqual([60]);
  });
});

describe("turning a check off", () => {
  it("closes its problems without an alert", async () => {
    const site = await newSite();
    w.cert = { validFrom: w.clock, validTo: inDays(400), issuer: "", invalid: "it is self-signed" };
    await w.run();
    const all = Object.fromEntries(SETTING_KEYS.map((k) => [k, { enabled: k !== "ssl" }])) as SiteChecksInput;
    await saveSiteChecks(w.owner, site.id, all);
    await w.run();
    expect(await w.alerts()).toEqual(["check_critical:ssl"]);
    expect(await open(site.id)).toEqual([]);
    expect((await db.select().from(siteCheckSettings).where(eq(siteCheckSettings.siteId, site.id))).length).toBe(SETTING_KEYS.length);
    expect(await listRenewals(w.owner, { kind: "ssl" })).toEqual([]);
  });
});

describe("manual renewals", () => {
  it("alerts, is renewed at once with a new date, and logs every change", async () => {
    const r = await saveRenewal(w.owner, null, renewal({ ownerId: w.owner.id }));
    await w.run();
    expect((await w.events()).map((e) => [e.payload.name, e.payload.daysLeft])).toEqual([["Hosting", 18]]);
    await expect(markRenewed(w.owner, r.id, "2026-01-10", w.clock)).rejects.toThrow("after the current one");
    await markRenewed(w.owner, r.id, "2028-01-10", w.clock);
    expect(await w.types()).toEqual(["expiry_soon", "expiry_renewed"]);
    expect(await listOpenEvents(w.owner, "monitoring")).toEqual([]);
    await w.run();
    expect(await w.types()).toHaveLength(2);
    await saveRenewal(w.owner, r.id, renewal({ name: "New name", renewsAt: "2028-01-10" }));
    await archiveRenewal(w.owner, r.id);
    await expect(getRenewal(w.owner, r.id)).rejects.toThrow("not found");
    expect(await listRenewals(w.owner)).toEqual([]);
    const log = await db.select().from(activityLog).where(eq(activityLog.targetId, r.id)).orderBy(activityLog.createdAt);
    expect(log.map((l) => l.action).sort()).toEqual(["renewal.archive", "renewal.create", "renewal.renew", "renewal.update"]);
  });

  it("treats a corrected date as a correction, not as a renewal", async () => {
    const r = await saveRenewal(w.owner, null, renewal({ renewsAt: "2026-12-25" }));
    await w.run();
    await saveRenewal(w.owner, r.id, renewal({ renewsAt: "2027-12-25" }));
    await w.run();
    expect(await w.types()).toEqual(["expiry_urgent"]);
    expect(await listOpenEvents(w.owner, "monitoring")).toEqual([]);
  });

  it("checks what is typed", async () => {
    for (const bad of [{ renewsAt: "soon" }, { cost: "a lot" }, { currency: "dollars" }, { name: " " }]) {
      await expect(saveRenewal(w.owner, null, renewal(bad))).rejects.toThrow();
    }
  });
});

describe("Upcoming renewals", () => {
  it("puts everything in one list by date, with filters", async () => {
    const client = await saveClient(w.owner, null, { name: unique("Client"), contactEmail: null, externalId: null });
    const site = await newSite({ clientId: client.id, access: [{ userId: w.owner.id }] });
    await setInfo(site, { expiresAt: inDays(100) });
    w.cert = { validFrom: inDays(-300), validTo: inDays(20), issuer: "", invalid: null };
    await w.run();
    await saveRenewal(w.owner, null, renewal({ ownerId: w.owner.id, renewsAt: "2026-12-20" }));
    const list = (f = {}) => listRenewals(w.owner, f, w.clock).then((l) => l.map((r) => [r.kind, r.daysLeft, r.source]));
    expect(await list()).toEqual([["hosting", -3, "manual"], ["ssl", 20, "certificate"], ["domain", 100, "rdap"]]);
    expect(await list({ kind: "domain" })).toEqual([["domain", 100, "rdap"]]);
    expect(await list({ clientId: client.id })).toHaveLength(2);
    expect(await list({ ownerId: w.owner.id })).toHaveLength(3);
    const other = (await w.ws.add("developer")).ctx;
    expect(await list({ ownerId: other.id })).toEqual([]);
    expect((await listMonitoring(w.owner)).sites[0]).toMatchObject({ domainDays: expect.any(Number), sslDays: expect.any(Number) });
  });

  it("shows a Client only their own sites, without costs and owners", async () => {
    const client = await saveClient(w.owner, null, { name: unique("Client"), contactEmail: null, externalId: null });
    const mine = await newSite({ clientId: client.id });
    const other = await newSite();
    for (const s of [mine, other]) await saveRenewal(w.owner, null, renewal({ siteId: s.id, ownerId: w.owner.id }));
    await saveRenewal(w.owner, null, renewal({ name: "Office" }));
    const viewer = await reload((await w.ws.add("client", { clientId: client.id })).ctx);
    const rows = await listRenewals(viewer);
    expect(rows).toHaveLength(3);
    expect(rows.every((r) => r.site?.id === mine.id && !r.canManage && r.cost === null && r.owner === null)).toBe(true);
    await expect(getSiteRenewals(viewer, other.id)).rejects.toThrow("permission");
    await expect(renewalOptions(viewer)).rejects.toThrow("permission");
    await expect(saveRenewal(viewer, null, renewal({ siteId: mine.id }))).rejects.toThrow("permission");
    await expect(saveManualExpiry(viewer, mine.id, "2027-01-01")).rejects.toThrow("permission");
  });

  it("keeps workspaces apart", async () => {
    const site = await newSite();
    const r = await saveRenewal(w.owner, null, renewal());
    const stranger = (await setupWorkspace()).owner.ctx;
    expect(await listRenewals(stranger)).toEqual([]);
    await expect(getRenewal(stranger, r.id)).rejects.toThrow("not found");
    await expect(saveRenewal(stranger, r.id, renewal())).rejects.toThrow("not found");
    await expect(saveRenewal(stranger, null, renewal({ siteId: site.id }))).rejects.toThrow("not found");
    await expect(saveRenewal(stranger, null, renewal({ ownerId: w.owner.id }))).rejects.toThrow("not a member");
    await expect(getSiteRenewals(stranger, site.id)).rejects.toThrow("not found");
    await expect(acceptChange(stranger, site.id, "dns")).rejects.toThrow("not found");
    expect(await db.select().from(events).where(eq(events.workspaceId, stranger.workspace.id)).orderBy(events.createdAt)).toEqual([]);
  });
});
