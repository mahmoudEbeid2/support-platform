import { readFileSync } from "node:fs";
import { asc, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { ackEvent, listOpenEvents } from "@/core/events/inbox";
import { events } from "@/core/events/schema";
import { renderEvent } from "@/core/events/service";
import type { Fetcher } from "@/core/http/safe-fetch";
import { sites } from "@/core/sites/schema";
import { forgetBootstrap } from "@/modules/monitoring/domain/lookup";
import { parseMy, parseRdap, parseTr } from "@/modules/monitoring/domain/parse";
import { refreshDomains, type RefreshDeps } from "@/modules/monitoring/domain/refresh";
import { originName, parseAsName, parseIpRdap, parseOrigin, serverFor, type AsInfo } from "@/modules/monitoring/providers/ip";
import { dnsName, emailName, hostOf, knownNames, registrarName, type IpOwner } from "@/core/providers/providers";
import { getSiteProviders, listProviderNames, saveManualProvider, saveWhereWePay } from "@/modules/monitoring/providers/service";
import { listRenewals } from "@/modules/monitoring/renewals";
import { ipInfo, siteProviders } from "@/modules/monitoring/schema";
import { listMonitoring } from "@/modules/monitoring/service";
import { addSite, setupWorkspace, unique } from "./helpers";

// Real answers, with the contact data replaced.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const owner = (o: Partial<IpOwner>): IpOwner => ({ org: null, network: null, asn: null, asName: null, country: null, ...o });

describe("the registrar", () => {
  it("comes with its IANA ID and link when the registry gives them", () => {
    expect(parseRdap(fixture("domain/com.json"), "x.com")).toMatchObject({ registrar: "MarkMonitor Inc.", registrarId: "292", registrarUrl: "http://www.markmonitor.com" });
    expect(parseMy(fixture("domain/my.txt"), "x.com.my")).toMatchObject({ registrar: "Integricity Technology Sdn Bhd", registrarId: "60999989", registrarUrl: "https://integricity.com/" });
    expect(parseTr(fixture("domain/tr.txt"), "x.com.tr")).toMatchObject({ registrar: "ODTÜ GELİŞTİRME VAKFI BİLGİ TEKNOLOJİLERİ SAN. VE TİC. A.Ş.", registrarId: null, registrarUrl: null });
  });
  it("is null when it is missing, and never brings an unsafe link", () => {
    expect(parseTr(fixture("domain/tr.txt").replace(/Organization Name.*/, "Organization Name\t: -"), "x.com.tr").registrar).toBeNull();
    expect(parseRdap(fixture("domain/com.json").replace("http://www.markmonitor.com", "javascript:alert(1)"), "x.com").registrarUrl).toBeNull();
    expect(parseRdap(fixture("domain/com.json").replace("http://www.markmonitor.com", "https://rdap.markmonitor.com/rdap/"), "x.com").registrarUrl).toBeNull();
  });
  // Real answers of three registrars, with the owner hidden or not.
  it.each([
    ["pharmavet", "ATAK DOMAİN BİLGİ TEKNOLOJİLERİ ANONİM ŞİRKETİ", "Atak Domain", "2028-01-06"],
    ["natro", "Çizgi Telekomünikasyon A.Ş.", "Natro", "2029-01-03"],
    ["isimtescil", "İsimtescil Bilişim Anonim Şirketi", "İsimtescil", "2030-08-21"],
  ])("is read from .tr: %s", (file, raw, name, expires) => {
    const data = parseTr(fixture(`domain/tr-${file}.txt`), "x.tr");
    expect(data).toMatchObject({ registrar: raw, reseller: null, expiresAt: new Date(expires) });
    expect(registrarName(data.registrar!)).toBe(name);
  });
  it("is read from the second .my registry too", () => {
    const data = parseMy(fixture("domain/my-exabytes.txt"), "exabytes.my");
    expect(data).toMatchObject({ registrar: "Exabytes Network Sdn Bhd", registrarId: "60999954", registrarUrl: "https://exabytes.my", reseller: null });
    expect(registrarName(data.registrar!)).toBe("Exabytes");
  });
  it.each([
    ["GoDaddy.com, LLC", "GoDaddy"], ["NAMECHEAP INC", "Namecheap"], ["HOSTINGER operations, UAB", "Hostinger"], ["Çizgi Telekomünikasyon A.Ş.", "Natro"],
    ["FBS Bilişim Çözümleri", "İsimtescil"], ["Exa Bytes Network Sdn Bhd", "Exabytes"], ["Some Small Registrar Ltd", "Some Small Registrar Ltd"],
  ])("%s is shown as %s", (raw, name) => expect(registrarName(raw)).toBe(name));
});

describe("the reseller", () => {
  const sold = (role: string, name: string, entities: object[] = []) => ({ roles: [role], vcardArray: ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", name]]], entities });
  it("is read from WHOIS", () => {
    for (const parse of [parseMy, parseTr]) {
      const file = parse === parseMy ? "domain/my-exabytes.txt" : "domain/tr-natro.txt";
      expect(parse(`${fixture(file)}\nReseller: Small Agency Ltd\r\n`, "x").reseller).toBe("Small Agency Ltd");
      expect(parse(`${fixture(file)}\nReseller: \r\nNext: x`, "x").reseller).toBeNull();
    }
  });
  it("is read from RDAP, next to the registrar or inside it", () => {
    const answer = (entities: object[]) => parseRdap(JSON.stringify({ events: [{ eventAction: "expiration", eventDate: "2028-01-01" }], entities }), "x.com");
    const reseller = sold("reseller", "Small Agency Ltd");
    expect(answer([sold("registrar", "Tucows"), reseller])).toMatchObject({ registrar: "Tucows", reseller: "Small Agency Ltd" });
    expect(answer([sold("registrar", "Tucows", [reseller])])).toMatchObject({ registrar: "Tucows", reseller: "Small Agency Ltd" });
    expect(answer([sold("registrar", "Tucows")]).reseller).toBeNull();
  });
});

describe("the owner of an address", () => {
  it.each([
    ["hetzner", { org: "Hetzner Online GmbH", country: "DE" }, "Hetzner", false],
    ["cloudflare", { org: "Cloudflare, Inc.", country: null }, "Cloudflare", true],
    ["exabytes", { org: "Exa Bytes Network Sdn.Bhd.", country: "MY" }, "Exabytes", false],
    // RIPE names only a maintainer here, so the name of the range decides.
    ["natro", { org: null, network: "NATRO-COM-HOSTING", country: "TR" }, "Natro", false],
  ])("reads RDAP: %s", (file, data, name, proxy) => {
    const parsed = parseIpRdap(fixture(`ip/${file}.json`));
    expect(parsed).toMatchObject(data);
    expect(hostOf(owner(parsed))).toEqual({ name, proxy });
  });
  it("trusts the owner before the network that carries the address", () => {
    expect(hostOf(owner({ ...parseIpRdap(fixture("ip/vercel.json")), asn: 16509 }))).toEqual({ name: "Vercel", proxy: false });
    expect(hostOf(owner({ org: "Example Customer Ltd", asn: 24940 }))?.name).toBe("Hetzner");
    expect(hostOf(owner({ org: "Akamai Technologies, Inc.", asn: 63949 }))).toEqual({ name: "Linode", proxy: false });
    expect(hostOf(owner({ org: "Akamai Technologies, Inc.", asn: 20940 }))).toEqual({ name: "Akamai", proxy: true });
    expect(hostOf(owner({ org: "Amazon.com, Inc.", network: "AMAZON-CF" }))).toEqual({ name: "Amazon CloudFront", proxy: true });
    expect(hostOf(owner({ org: "Tiny Host Ltd" }))).toEqual({ name: "Tiny Host Ltd", proxy: false });
    expect(hostOf(owner({}))).toBeNull();
    // Zume rents its addresses: the machine tells, by its address or by its own name.
    for (const zume of [{ ip: "185.221.63.17" }, { ip: "185.221.63.99", server: "web3.bhx.zumedns.com" }]) expect(hostOf(owner({ org: "Alpha Internet Limited", ...zume }))).toEqual({ name: "Zume", proxy: false });
    expect(hostOf(owner({ org: "Alpha Internet Limited", ip: "185.221.63.99", server: "notzumedns.com" }))?.name).toBe("Alpha Internet Limited");
  });
  it("refuses other answers", () => expect(() => parseIpRdap("{}")).toThrow("Not an RDAP answer"));
  it("finds the registry of an address by its range", () => {
    const v4: [string, string][] = [["5.0.0.0/8", "ripe"], ["1.0.0.0/8", "apnic"]];
    expect(serverFor("5.9.1.1", v4)).toBe("ripe");
    expect(serverFor("9.9.9.9", v4)).toBeUndefined();
    expect(serverFor("2a01:4f8::1", [["2a00::/12", "ripe"], ["2000::/3", "wide"]])).toBe("ripe");
  });
  it("asks for the network number and reads the answer", () => {
    expect(originName("213.133.116.44")).toBe("44.116.133.213.origin.asn.cymru.com");
    expect(originName("2a02:4780:8::1")).toBe("1.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.0.8.0.0.0.0.8.7.4.2.0.a.2.origin6.asn.cymru.com");
    expect(parseOrigin(["1 | 198.27.64.0/18 | CA | arin | 2012-08-28", "16276 | 198.27.92.0/24 | CA | arin | 2012-08-28"])).toEqual({ asn: 16276, country: "CA" });
    expect(parseOrigin([])).toBeNull();
    expect(parseAsName("24940 | DE | ripencc | 2002-06-03 | HETZNER-AS - Hetzner Online GmbH, DE")).toBe("Hetzner Online GmbH");
    expect(parseAsName(undefined)).toBeNull();
  });
});

describe("DNS and email", () => {
  it.each([
    [["ada.ns.cloudflare.com"], "Cloudflare"], [["ns01.domaincontrol.com"], "GoDaddy"], [["ns-12.awsdns-34.co.uk"], "Amazon"],
    [["ns1.example.com"], "Own nameservers"], [["ns1.tinydns.net"], "tinydns.net"], [["ns.cloudflare.com.evil.org"], "evil.org"],
  ])("%s → %s", (ns, name) => expect(dnsName(ns, "example.com")).toBe(name));
  it.each([
    [["1 aspmx.l.google.com", "10 alt1.aspmx.l.google.com"], "Google Workspace"], [["0 example-com.mail.protection.outlook.com"], "Microsoft 365"],
    [["10 mx.zoho.eu"], "Zoho"], [["10 mx2.zoho.com"], "Zoho"], [["10 mail.example.com"], "Own mail server"],
    [["10 backup.other.net", "5 mx.first.org"], "first.org"], [[], "None"], [["0 "], "None"],
  ])("%s → %s", (mx, name) => expect(emailName(mx, "example.com")).toBe(name));
  it("doesn't suggest a proxy as a host", () => {
    expect(knownNames("hosting")).toContain("Hetzner");
    expect(knownNames("hosting")).not.toContain("Cloudflare");
  });
});

describe("the daily search", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let world: { a: string[] | Error; aaaa: string[]; mx: string[] | Error; ns: string[]; as: AsInfo | Error; tr: string; registrar: number | object; ip: Record<string, string | number>; ptr: string[]; now: Date };
  let asked: string[];
  const [HETZNER, HETZNER2, CLOUDFLARE, NATRO] = ["5.1.0.1", "5.1.0.2", "5.1.0.3", "5.1.0.4"] as const;
  beforeEach(async () => {
    ws = await setupWorkspace();
    asked = [];
    forgetBootstrap();
    // The cache is shared by all workspaces.
    await db.delete(ipInfo);
    world = {
      a: [HETZNER], aaaa: [], mx: ["10 mail.x.com"], ns: ["ada.ns.cloudflare.com"], ptr: [], as: { asn: 1, asName: "Test", country: "DE" }, tr: fixture("domain/tr.txt"),
      registrar: { objectClassName: "domain", entities: [{ roles: ["reseller"], vcardArray: ["vcard", [["fn", {}, "text", "Hostinger UAB"]]] }] },
      ip: { [HETZNER]: "hetzner", [HETZNER2]: "hetzner", [CLOUDFLARE]: "cloudflare", [NATRO]: "natro" }, now: new Date("2026-12-24T04:20:00Z"),
    };
  });
  const give = async <T>(v: T | Error) => {
    if (v instanceof Error) throw v;
    return v;
  };
  const get: Fetcher = async (url) => {
    asked.push(url);
    if (url.includes("rdap.verisign.com")) return reply(url, fixture("domain/com.json"));
    // The registrar's own server, from the registry's answer.
    if (url.includes("rdap.markmonitor.com")) return typeof world.registrar === "number" ? reply(url, "", world.registrar) : reply(url, JSON.stringify(world.registrar));
    if (url.includes("data.iana.org")) return reply(url, JSON.stringify({ services: [[[url.includes("ipv6") ? "2a00::/12" : "5.0.0.0/8"], ["https://rdap.ip.test/"]]] }));
    const found = world.ip[url.split("/ip/")[1]!];
    return typeof found === "string" ? reply(url, fixture(`ip/${found}.json`)) : reply(url, "", found ?? 404);
  };
  const reply = (url: string, body: string, status = 200) => ({ status, url, headers: new Headers(), body });
  const deps: RefreshDeps = {
    get, whois: async () => world.tr, delayMs: 0, now: () => world.now, asn: () => give(world.as),
    records: { a: () => give(world.a), aaaa: () => give(world.aaaa), mx: () => give(world.mx), ns: () => give(world.ns), ptr: () => give(world.ptr) },
  };
  const run = async (siteId?: string) => {
    world.now = new Date(world.now.getTime() + 86_400_000);
    return refreshDomains({ workspaceId: ws.workspace.id, siteId, signal: new AbortController().signal }, deps);
  };
  const add = (domain = `${unique("p")}.com.tr`) => addSite(ws.owner.ctx, domain);
  const row = async (siteId: string) => (await db.select().from(siteProviders).where(eq(siteProviders.siteId, siteId)))[0];
  const sent = () => db.select().from(events).where(eq(events.workspaceId, ws.workspace.id)).orderBy(asc(events.createdAt));
  const changes = async () => (await sent()).map((e) => `${e.type.replace("monitoring.", "")}: ${e.payload.from} → ${e.payload.to}`);
  const registrar = (name: string) => (world.tr = fixture("domain/tr.txt").replace(/Organization Name.*/, `Organization Name\t: ${name}`));
  const ipQuestions = () => asked.filter((u) => u.includes("/ip/"));

  it("stores names and raw values, and the first time is not a change", async () => {
    const site = await add();
    world.mx = ["1 aspmx.l.google.com"];
    expect(await run()).toEqual({ processed: 1, errors: [] });
    expect(await row(site.id)).toMatchObject({
      registrar: "METU (ODTÜ)", registrarRaw: "ODTÜ GELİŞTİRME VAKFI BİLGİ TEKNOLOJİLERİ SAN. VE TİC. A.Ş.",
      hostingOrg: "Hetzner", hostingRaw: "Hetzner Online GmbH", hostingIp: HETZNER, hostingAsn: 1, hostingCountry: "DE", behindProxy: false,
      dnsProvider: "Google", dnsRaw: ["ns1.google.com", "ns2.google.com", "ns3.google.com", "ns4.google.com"],
      emailProvider: "Google Workspace", emailRaw: ["1 aspmx.l.google.com"], error: null, checkedAt: world.now,
    });
    expect(await sent()).toEqual([]);
  });

  it("asks the registrar for its reseller, and keeps the last answer when that fails", async () => {
    const site = await add(`${unique("p")}.com`);
    expect(await run()).toEqual({ processed: 1, errors: [] });
    const known = { registrar: "MarkMonitor", registrarRaw: "MarkMonitor Inc.", registrarIanaId: "292", registrarUrl: "http://www.markmonitor.com", reseller: "Hostinger", resellerRaw: "Hostinger UAB" };
    expect(await row(site.id)).toMatchObject(known);
    expect((await getSiteProviders(ws.owner.ctx, site.id)).reseller).toEqual({ name: "Hostinger", raw: "Hostinger UAB" });
    world.registrar = 429;
    expect(await run()).toEqual({ processed: 1, errors: [] });
    expect(await row(site.id)).toMatchObject(known);
    // It answered, and there is none.
    world.registrar = { objectClassName: "domain", entities: [] };
    await run();
    expect(await row(site.id)).toMatchObject({ ...known, reseller: null, resellerRaw: null });
    expect(await sent()).toEqual([]);
  });

  it("names the provider of a rented server, and keeps the owner of the address as a detail", async () => {
    const site = await add();
    world.ptr = ["web2.bhx.zumedns.com"];
    await run();
    expect(await row(site.id)).toMatchObject({ hostingOrg: "Zume", hostingRaw: "Hetzner Online GmbH" });
    const view = await getSiteProviders(ws.owner.ctx, site.id);
    expect(view.items.find((i) => i.kind === "hosting")!.name).toBe("Zume");
    expect(view.network).toBe("Hetzner Online GmbH");
    // Without the name of the server it is the owner again, and that is not a move.
    world.ptr = [];
    await run();
    expect(await row(site.id)).toMatchObject({ hostingOrg: "Hetzner" });
    expect((await getSiteProviders(ws.owner.ctx, site.id)).network).toBeNull();
    expect(await sent()).toEqual([]);
  });

  it("asks once per address, and again after a week", async () => {
    await add();
    await add();
    await run();
    await run();
    expect(ipQuestions()).toHaveLength(1);
    for (let i = 0; i < 6; i++) await run();
    expect(ipQuestions()).toHaveLength(2);
  });

  it("uses IPv6 when there is no IPv4, and never asks about a private address", async () => {
    const site = await add();
    world.a = ["10.0.0.5"];
    await run();
    expect((await row(site.id))?.hostingIp).toBeNull();
    world.a = [];
    world.aaaa = ["2a01:4f8::1"];
    world.ip["2a01:4f8::1"] = "hetzner";
    await run();
    expect(await row(site.id)).toMatchObject({ hostingIp: "2a01:4f8::1", hostingOrg: "Hetzner" });
  });

  it("tells about each change once, old → new", async () => {
    const site = await add();
    await run();
    registrar("Çizgi Telekomünikasyon A.Ş.");
    world.a = [NATRO];
    world.mx = ["10 mx.zoho.com"];
    await run();
    await run();
    expect((await changes()).sort()).toEqual([
      "email_provider_changed: x.com → Zoho", "hosting_changed: Hetzner → Natro", "registrar_changed: METU (ODTÜ) → Natro",
    ]);
    const all = await sent();
    expect(Object.fromEntries(all.map((e) => [e.type.replace("monitoring.", ""), e.severity]))).toEqual({ registrar_changed: "warning", hosting_changed: "info", email_provider_changed: "warning" });
    const texts = all.map((e) => renderEvent("monitoring", { ...e, site }, "Africa/Cairo"));
    expect(texts.find((t) => t.title.includes("registrar"))).toMatchObject({ title: `🟡 ${site.domain}: the registrar changed`, lines: ["METU (ODTÜ) → Natro", expect.stringContaining("transferred")] });
    expect(texts.find((t) => t.title.includes("host"))?.title).toBe(`ℹ️ ${site.domain} moved to a new host`);
  });

  it("stays quiet for the same company with another spelling or address, and for failures", async () => {
    await add();
    registrar("Foo Domains, Inc.");
    await run();
    registrar("FOO DOMAINS INC");
    world.a = [HETZNER2];
    await run();
    // The registrar is missing, DNS fails, the registry of addresses fails.
    registrar("-");
    world.mx = new Error("SERVFAIL");
    world.a = [NATRO];
    world.ip[NATRO] = 500;
    const { errors } = await run();
    expect(errors).toMatchObject([{ message: expect.stringContaining("HTTP 500") }]);
    world.a = new Error("SERVFAIL");
    await run();
    expect(await sent()).toEqual([]);
    const [one] = await db.select().from(siteProviders).where(eq(siteProviders.workspaceId, ws.workspace.id));
    expect(one).toMatchObject({ registrar: "FOO DOMAINS INC", hostingOrg: "Hetzner", hostingIp: HETZNER2, emailProvider: "x.com" });
  });

  it("doesn't take a second address for a move, and wants to see a change twice", async () => {
    const site = await add();
    await run();
    world.a = ["5.0.0.1", HETZNER];
    await run();
    expect((await row(site.id))?.hostingIp).toBe(HETZNER);
    let n = 0;
    const flaky = { ...deps, records: { ...deps.records, mx: async () => (n++ ? ["10 mail.x.com"] : []) } };
    world.now = new Date(world.now.getTime() + 86_400_000);
    await refreshDomains({ workspaceId: ws.workspace.id, signal: new AbortController().signal }, flaky);
    expect(n).toBe(2);
    expect(await sent()).toEqual([]);
  });

  it("tells once for a domain with several sites, but a host is per site", async () => {
    const root = `${unique("r")}.com.tr`;
    const [main, shop] = [await add(root), await add(`shop.${root}`)];
    await run();
    registrar("Natro");
    world.a = [NATRO];
    // One site alone first: the subdomain doesn't speak for the domain.
    await run(shop.id);
    await run();
    const all = await sent();
    expect(all.filter((e) => e.type === "monitoring.registrar_changed").map((e) => e.siteId)).toEqual([main.id]);
    expect(all.filter((e) => e.type === "monitoring.hosting_changed").map((e) => e.siteId).sort()).toEqual([main.id, shop.id].sort());
  });

  it("starts over when the site gets another domain", async () => {
    const site = await add();
    await run();
    const domain = `${unique("n")}.com.tr`;
    await db.update(sites).set({ domain, registrableDomain: domain, url: `https://${domain}/` }).where(eq(sites.id, site.id));
    expect((await getSiteProviders(ws.owner.ctx, site.id)).items.every((i) => i.name === null)).toBe(true);
    registrar("Natro");
    world.a = [NATRO];
    await run();
    expect(await row(site.id)).toMatchObject({ domain, registrar: "Natro", hostingOrg: "Natro" });
    expect(await sent()).toEqual([]);
  });

  describe("behind Cloudflare", () => {
    it("says that the real host is hidden, and uses the one typed by hand", async () => {
      const site = await add();
      await run();
      world.a = [CLOUDFLARE];
      await run();
      const [event] = await sent();
      expect(renderEvent("monitoring", { ...event!, site }, "Africa/Cairo").title).toBe(`ℹ️ ${site.domain} is behind Cloudflare now`);
      const hosting = async () => (await getSiteProviders(ws.owner.ctx, site.id)).items.find((i) => i.kind === "hosting");
      expect(await hosting()).toMatchObject({ name: "Behind Cloudflare", source: "auto" });
      await saveManualProvider(ws.owner.ctx, site.id, "hosting", { name: "hetzner", notes: "" });
      expect(await hosting()).toMatchObject({ name: "Hetzner", source: "manual", detected: "Behind Cloudflare" });
      expect((await getSiteProviders(ws.owner.ctx, site.id)).proxy).toBe("Cloudflare");
    });
  });

  describe("values typed by hand", () => {
    it("win, survive the next run, and go away when emptied", async () => {
      const site = await add();
      await saveManualProvider(ws.owner.ctx, site.id, "registrar", { name: "  godaddy ", notes: "team@example.com" });
      await run();
      const read = async () => (await getSiteProviders(ws.owner.ctx, site.id)).items[0];
      expect(await read()).toMatchObject({ name: "GoDaddy", source: "manual", detected: "METU (ODTÜ)", notes: "team@example.com", url: "https://www.godaddy.com" });
      await saveManualProvider(ws.owner.ctx, site.id, "registrar", { name: " ", notes: "team@example.com" });
      expect(await read()).toMatchObject({ name: "METU (ODTÜ)", source: "auto", notes: "team@example.com" });
      const log = await db.select().from(activityLog).where(eq(activityLog.targetId, site.id)).orderBy(activityLog.createdAt);
      expect(log.filter((l) => l.action === "monitoring.manual_provider")).toHaveLength(2);
      expect(JSON.stringify(log)).not.toContain("team@example.com");
    });

    it("are only for those who manage renewals, inside the workspace", async () => {
      const site = await add();
      await saveManualProvider(ws.owner.ctx, site.id, "registrar", { name: "Natro", notes: "team@example.com" });
      const designer = (await ws.add("designer")).ctx;
      const stranger = (await setupWorkspace()).owner.ctx;
      await expect(saveManualProvider(designer, site.id, "registrar", { name: "x", notes: "" })).rejects.toThrow("permission");
      await expect(saveManualProvider(stranger, site.id, "registrar", { name: "x", notes: "" })).rejects.toThrow("not found");
      await expect(getSiteProviders(stranger, site.id)).rejects.toThrow("not found");
      expect(await listProviderNames(stranger)).toEqual({ registrars: [], hosts: [] });
      await expect(saveManualProvider(ws.owner.ctx, site.id, "password" as never, { name: "x", notes: "" })).rejects.toThrow("Unknown provider");
    });
  });

  describe("where we pay", () => {
    const pay = { at: "Hostinger – client account", login: "team@example.com", url: "https://hpanel.example.com/domains", notes: "Ask Sara first" };
    const none = { at: null, login: null, url: null, notes: null };

    it("is never touched by the lookup, also when the registrar changes", async () => {
      const site = await add();
      await saveWhereWePay(ws.owner.ctx, site.id, pay);
      await saveManualProvider(ws.owner.ctx, site.id, "dns", { name: "Cloudflare", notes: "dns@example.com" });
      await run();
      registrar("Natro");
      await run();
      const read = await getSiteProviders(ws.owner.ctx, site.id);
      expect(read.pay).toEqual(pay);
      expect(read.items[0]).toMatchObject({ name: "Natro", source: "auto" });
      expect(read.items[2]).toMatchObject({ name: "Cloudflare", source: "manual", detected: "Google", notes: "dns@example.com" });
      expect(await listRenewals(ws.owner.ctx, { kind: "domain" })).toMatchObject([{ registrar: { name: "Natro" }, pay: { at: pay.at, url: pay.url } }]);
      await saveWhereWePay(ws.owner.ctx, site.id, { at: " ", login: "", url: "", notes: "" });
      expect((await getSiteProviders(ws.owner.ctx, site.id)).pay).toEqual(none);
    });

    it("is only for those who manage renewals, and the log keeps the login out", async () => {
      const site = await add();
      await saveWhereWePay(ws.owner.ctx, site.id, pay);
      const designer = (await ws.add("designer", [site.id])).ctx;
      expect((await getSiteProviders(designer, site.id)).pay).toBeNull();
      expect((await listMonitoring(designer)).sites).toMatchObject([{ id: site.id, pay: null }]);
      expect((await listRenewals(designer, { kind: "domain" }))[0]!.pay).toBeNull();
      await expect(saveWhereWePay(designer, site.id, pay)).rejects.toThrow("permission");
      const stranger = (await setupWorkspace()).owner.ctx;
      await expect(saveWhereWePay(stranger, site.id, pay)).rejects.toThrow("not found");
      const log = JSON.stringify(await db.select().from(activityLog).where(eq(activityLog.targetId, site.id)).orderBy(activityLog.createdAt));
      expect(log).toContain(pay.at);
      expect(log).not.toContain(pay.login);
      expect(log).not.toContain(pay.notes);
    });

    it.each(["javascript:alert(1)", "https://me:secret@example.com/", "https://192.168.1.5/", "http://localhost/"])("refuses the link %s", async (url) => {
      const site = await add();
      await expect(saveWhereWePay(ws.owner.ctx, site.id, { ...pay, url })).rejects.toThrow();
      expect((await getSiteProviders(ws.owner.ctx, site.id)).pay).toEqual(none);
    });
  });

  it("filters the dashboard and the renewals by what is shown", async () => {
    const [a, b] = [await add(), await add()];
    await run();
    await saveManualProvider(ws.owner.ctx, b.id, "registrar", { name: "GoDaddy", notes: "" });
    await saveManualProvider(ws.owner.ctx, b.id, "hosting", { name: "Natro", notes: "" });
    const owner = ws.owner.ctx;
    expect(await listProviderNames(owner)).toEqual({ registrars: ["GoDaddy", "METU (ODTÜ)"], hosts: ["Hetzner", "Natro"] });
    const ids = async (f: object) => (await listMonitoring(owner, f)).sites.map((s) => s.id);
    expect(await ids({ registrar: "GoDaddy" })).toEqual([b.id]);
    expect(await ids({ hosting: "Hetzner" })).toEqual([a.id]);
    expect(await ids({ registrar: "GoDaddy", hosting: "Hetzner" })).toEqual([]);
    expect(await listRenewals(owner, { registrar: "GoDaddy" })).toMatchObject([{ kind: "domain", name: b.domain, registrar: { name: "GoDaddy", source: "manual" } }]);
    expect((await listRenewals(owner)).filter((r) => r.kind === "ssl").every((r) => r.registrar === null)).toBe(true);
  });

  it("acknowledging a change takes it off the open list", async () => {
    await add();
    await run();
    registrar("Natro");
    await run();
    const [open] = await listOpenEvents(ws.owner.ctx, "monitoring");
    await ackEvent(ws.owner.ctx, open!.id);
    expect(await listOpenEvents(ws.owner.ctx, "monitoring")).toEqual([]);
  });
});
