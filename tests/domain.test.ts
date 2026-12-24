import { readFileSync } from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import type { Fetcher } from "@/core/http/safe-fetch";
import { sites } from "@/core/sites/schema";
import { setSiteArchived } from "@/core/sites/service";
import { forgetBootstrap, queryWhois } from "@/modules/monitoring/domain/lookup";
import { isBadStatus, NotRegisteredError, parseMy, parseRdap, parseTr } from "@/modules/monitoring/domain/parse";
import { refreshDomains, type RefreshDeps } from "@/modules/monitoring/domain/refresh";
import { effectiveExpiry } from "@/modules/monitoring/expiry";
import { domainInfo } from "@/modules/monitoring/schema";
import { addSite, setupWorkspace, unique } from "./helpers";

// Real answers from the registries, with the contact data replaced.
const fixture = (name: string) => readFileSync(new URL(`./fixtures/domain/${name}`, import.meta.url), "utf8");

describe("parsers", () => {
  it("reads RDAP", () => {
    expect(parseRdap(fixture("com.json"), "wordpress.com")).toEqual({
      expiresAt: new Date("2033-03-03T12:13:23Z"),
      statuses: ["clientDeleteProhibited", "clientTransferProhibited", "clientUpdateProhibited", "serverDeleteProhibited", "serverTransferProhibited", "serverUpdateProhibited"],
      transferLocked: true,
      nameservers: ["ns1.wordpress.com", "ns2.wordpress.com", "ns3.wordpress.com", "ns4.wordpress.com"],
      registrar: "MarkMonitor Inc.",
      registrarId: "292",
      registrarUrl: "http://www.markmonitor.com",
      reseller: null,
    });
  });

  it("reads .tr", () => {
    expect(parseTr(fixture("tr.txt"), "google.com.tr")).toEqual({
      expiresAt: new Date("2027-08-22T00:00:00Z"),
      statuses: ["active"],
      transferLocked: true,
      nameservers: ["ns1.google.com", "ns2.google.com", "ns3.google.com", "ns4.google.com"],
      registrar: "ODTÜ GELİŞTİRME VAKFI BİLGİ TEKNOLOJİLERİ SAN. VE TİC. A.Ş.",
      registrarId: null,
      registrarUrl: null,
      reseller: null,
    });
    // Nameservers with their addresses on the same line.
    expect(parseTr(fixture("tr-glue.txt"), "turkiye.gov.tr").nameservers).toEqual(["ns1.turkiye.gov.tr", "ns2.turkiye.gov.tr"]);
    expect(parseTr(fixture("tr.txt").replaceAll("\n", "\r\n"), "google.com.tr").nameservers).toHaveLength(4);
  });

  it("sees a suspended, frozen and unlocked .tr domain", () => {
    const raw = fixture("tr.txt")
      .replace("Domain Status: Active", "Domain Status: Suspended")
      .replace("Frozen Status: -", "Frozen Status: Court order")
      .replace("The domain is LOCKED to transfer", "The domain is UNLOCKED to transfer");
    const data = parseTr(raw, "x.com.tr");
    expect(data.statuses).toEqual(["suspended (Suspended)", "frozen (Court order)"]);
    expect(data.statuses.every(isBadStatus)).toBe(true);
    expect(data.transferLocked).toBe(false);
  });

  it("reads .my", () => {
    expect(parseMy(fixture("my.txt"), "google.com.my")).toEqual({
      expiresAt: new Date("2027-09-20T16:00:00Z"),
      statuses: ["ok"],
      transferLocked: false,
      nameservers: ["ns1.google.com", "ns2.google.com", "ns3.google.com", "ns4.google.com"],
      registrar: "Integricity Technology Sdn Bhd",
      registrarId: "60999989",
      registrarUrl: "https://integricity.com/",
      reseller: null,
    });
    expect(parseMy(fixture("my-locked.txt"), "maybank.com.my")).toMatchObject({ transferLocked: true, statuses: ["clientTransferProhibited"] });
  });

  it("tells an unregistered domain from an answer it can't read", () => {
    expect(() => parseTr(fixture("tr-free.txt"), "x.com.tr")).toThrow(NotRegisteredError);
    expect(() => parseMy(fixture("my-free.txt"), "x.com.my")).toThrow(NotRegisteredError);
    expect(() => parseTr("Rate limit exceeded", "x.com.tr")).toThrow("Unknown answer");
    expect(() => parseMy("", "x.com.my")).toThrow("Unknown answer");
    expect(() => parseTr(fixture("tr.txt").replace(/Expires on.*/, ""), "x.com.tr")).toThrow("no expiry date");
    expect(() => parseRdap("{}", "x.com")).toThrow("Not an RDAP answer");
  });

  it.each(["clientHold", "serverHold", "redemptionPeriod", "pendingDelete"])("%s is a bad status", (s) => expect(isBadStatus(s)).toBe(true));
  it.each(["ok", "active", "clientTransferProhibited", "autoRenewPeriod"])("%s is a normal status", (s) => expect(isBadStatus(s)).toBe(false));
});

describe("the WHOIS client", () => {
  const serve = async (answer: string | null) => {
    const asked: string[] = [];
    const server = createServer((socket) => {
      socket.on("error", () => {});
      socket.on("data", (d) => {
        asked.push(d.toString());
        if (answer !== null) socket.end(answer);
      });
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    return { asked, port: (server.address() as AddressInfo).port, server };
  };
  const signal = new AbortController().signal;

  it("asks one question and reads the whole answer", async () => {
    const { asked, port, server } = await serve(fixture("tr.txt"));
    expect(await queryWhois("127.0.0.1", "google.com.tr", signal, port)).toBe(fixture("tr.txt"));
    expect(asked).toEqual(["google.com.tr\r\n"]);
    server.close();
  });
  it("refuses empty and endless answers, and stops with the job", async () => {
    const empty = await serve("");
    await expect(queryWhois("127.0.0.1", "x", signal, empty.port)).rejects.toThrow("empty answer");
    empty.server.close();
    const big = await serve("x".repeat(200_000));
    await expect(queryWhois("127.0.0.1", "x", signal, big.port)).rejects.toThrow("too much data");
    big.server.close();
    const silent = await serve(null);
    await expect(queryWhois("127.0.0.1", "x", AbortSignal.timeout(50), silent.port)).rejects.toThrow();
    silent.server.close();
  });
});

describe("the daily refresh", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let asked: string[];
  let whois: (server: string, domain: string) => string;
  beforeEach(async () => {
    ws = await setupWorkspace();
    asked = [];
    whois = (server) => fixture(server.endsWith(".my") ? "my.txt" : "tr.txt");
    forgetBootstrap();
  });
  afterEach(() => forgetBootstrap());

  const get: Fetcher = async (url) => {
    asked.push(url);
    const body = url.includes("dns.json") ? JSON.stringify({ services: [[["org"], ["https://rdap.org.test/"]]] }) : fixture("com.json");
    return { status: 200, url, headers: new Headers(), body };
  };
  const deps: RefreshDeps = {
    get,
    whois: async (server, domain) => {
      asked.push(`${server} ${domain}`);
      return whois(server, domain);
    },
    delayMs: 0,
    // Providers have their own tests.
    records: { a: async () => [], aaaa: async () => [], mx: async () => [], ns: async () => [] },
    asn: async () => ({ asn: null, asName: null, country: null }),
    now: () => new Date("2026-12-23T04:20:00Z"),
  };
  const refresh = (siteId?: string) => refreshDomains({ workspaceId: ws.workspace.id, siteId, signal: new AbortController().signal }, deps);
  const add = (domain: string) => addSite(ws.owner.ctx, domain);
  const info = async (siteId: string) => (await db.select().from(domainInfo).where(eq(domainInfo.siteId, siteId)))[0];

  it("asks the right server for each TLD and stores source, date and raw answer", async () => {
    const [com, org, tr, my] = [await add(`${unique("a")}.com`), await add(`${unique("a")}.org`), await add(`${unique("a")}.com.tr`), await add(`${unique("a")}.com.my`)];
    expect(await refresh()).toEqual({ processed: 4, errors: [] });
    expect(asked.sort()).toEqual([
      "https://data.iana.org/rdap/dns.json", `https://rdap.markmonitor.com/rdap/domain/WORDPRESS.COM`, `https://rdap.markmonitor.com/rdap/domain/WORDPRESS.COM`,
      `https://rdap.org.test/domain/${org.domain}`, `https://rdap.verisign.com/com/v1/domain/${com.domain}`,
      `whois.mynic.my ${my.domain}`, `whois.trabis.gov.tr ${tr.domain}`,
    ]);
    expect(await info(com.id)).toMatchObject({ source: "rdap", expiresAt: new Date("2033-03-03T12:13:23Z"), raw: fixture("com.json"), rawCachedAt: deps.now(), error: null });
    expect(await info(tr.id)).toMatchObject({ source: "whois", expiresAt: new Date("2027-08-22T00:00:00Z"), domain: tr.domain });
    expect(await info(my.id)).toMatchObject({ source: "whois", expiresAt: new Date("2027-09-20T16:00:00Z") });
  });

  it("asks once for subdomains of one domain, and skips archived sites", async () => {
    const root = `${unique("b")}.com.tr`;
    const list = [await add(root), await add(`shop.${root}`)];
    await setSiteArchived(ws.owner.ctx, (await add(`${unique("p")}.com.tr`)).id, true);
    await refresh();
    expect(asked).toEqual([`whois.trabis.gov.tr ${root}`]);
    for (const s of list) expect((await info(s.id))?.domain).toBe(root);
  });

  it("keeps the last good data when a lookup fails", async () => {
    const site = await add(`${unique("c")}.com.tr`);
    await refresh();
    whois = () => "Rate limit exceeded";
    const result = await refresh(site.id);
    expect(result).toMatchObject({ processed: 0, errors: [{ siteId: site.id, message: expect.stringContaining("Unknown answer") }] });
    expect(await info(site.id)).toMatchObject({ expiresAt: new Date("2027-08-22T00:00:00Z"), nameservers: expect.arrayContaining(["ns1.google.com"]), error: expect.stringContaining("Unknown answer") });
    // One retry inside the run.
    expect(asked).toHaveLength(3);
  });

  it("explains TLDs without a lookup service", async () => {
    const site = await add(`${unique("d")}.io`);
    await refresh();
    expect((await info(site.id))?.error).toBe("There is no lookup service for .io. Enter the date by hand.");
  });

  it("leaves a failing server alone after three failures", async () => {
    for (let i = 0; i < 5; i++) await add(`${unique("e")}.com.my`);
    whois = () => {
      throw new Error("refused");
    };
    const { errors } = await refresh();
    expect(errors).toHaveLength(5);
    expect(asked).toHaveLength(6);
    expect(errors.at(-1)!.message).toContain("keeps failing");
  });

  it("forgets the old domain when the site moves to another one", async () => {
    const site = await add(`${unique("f")}.com.tr`);
    await refresh();
    const domain = `${unique("g")}.com.tr`;
    await db.update(sites).set({ domain, registrableDomain: domain }).where(eq(sites.id, site.id));
    whois = () => "broken";
    await refresh();
    expect(await info(site.id)).toMatchObject({ domain, expiresAt: null, nameservers: [], source: null });
  });
});

describe("the effective date", () => {
  const d = (s: string) => new Date(s);
  it("prefers the lookup, then the manual date", () => {
    const row = { expiresAt: d("2027-01-01"), manualExpiresAt: d("2028-01-01"), source: "rdap" as const, error: null };
    expect(effectiveExpiry(row)).toEqual({ expiresAt: d("2027-01-01"), source: "rdap" });
    expect(effectiveExpiry({ ...row, expiresAt: null })).toEqual({ expiresAt: d("2028-01-01"), source: "manual" });
    expect(effectiveExpiry({ ...row, expiresAt: null, manualExpiresAt: null })).toBeNull();
    expect(effectiveExpiry(null)).toBeNull();
  });
  it("lets a later manual date win only while lookups fail", () => {
    const row = { expiresAt: d("2027-01-01"), source: "whois" as const, error: "refused" };
    expect(effectiveExpiry({ ...row, manualExpiresAt: d("2028-01-01") })?.source).toBe("manual");
    // An old manual date must not raise a false alert.
    expect(effectiveExpiry({ ...row, manualExpiresAt: d("2025-01-01") })?.source).toBe("whois");
  });
});
