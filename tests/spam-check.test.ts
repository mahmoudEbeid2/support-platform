import { generateKeyPairSync } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { seedInbox, saveSeedInbox, saveSpamhausKey, spamSettings } from "@/core/settings/sending";
import { siteAccess } from "@/core/sites/schema";
import { addMailboxes, listMailboxes, saveMailbox, type MailboxInput } from "@/modules/vault/mailboxes";
import { mailListings, siteMailboxes } from "@/modules/vault/schema";
import { checkAuth, dkimProblem } from "@/modules/vault/spam/auth";
import type { MailDns } from "@/modules/vault/spam/dns";
import { readHeaders } from "@/modules/vault/spam/headers";
import { blocklists } from "@/modules/vault/spam/lists";
import { checkSeed, sendAndLook } from "@/modules/vault/spam/seed";
import { checkAllSpam, checkSpam, requestSpamTest, runSpamTests, siteSpam } from "@/modules/vault/spam/service";
import { readSpf, suggestSpf } from "@/modules/vault/spam/spf";
import { testLabel } from "@/modules/vault/spam/words";
import { addSite, setupWorkspace } from "./helpers";
import { imapServer, smtpServer, type Folder, type MailServer } from "./mail-servers";

const IP = "185.221.63.17";
const REVERSED = "17.63.221.185";
const KEY = generateKeyPairSync("rsa", { modulusLength: 2048 }).publicKey.export({ format: "der", type: "spki" }).toString("base64");
const failed = () => Object.assign(new Error("x"), { code: "ETIMEOUT" });

interface World { txt: Record<string, string[]>; a: Record<string, string[]>; mx: Record<string, string[]>; ptr: Record<string, string[]>; list: Record<string, string[]>; /** Zones that refuse the resolver of this machine. */ refuse: string[]; silent: string[]; asked: string[] }
const TESTS: Record<string, string> = { "2.0.0.127.zen.spamhaus.org": "127.0.0.2", "2.0.0.127.b.barracudacentral.org": "127.0.0.2", "2.0.0.127.bl.spamcop.net": "127.0.0.2", "2.0.0.127.dnsbl-1.uceprotect.net": "127.0.0.2", "2.0.0.127.psbl.surriel.com": "127.0.0.2", "dbltest.com.dbl.spamhaus.org": "127.0.1.2", "test.surbl.org.multi.surbl.org": "127.0.0.254", "test.uribl.com.multi.uribl.com": "127.0.0.14" };
const good = (domain = "example.com"): World => ({
  txt: { [domain]: ["google-site-verification=x", `v=spf1 +a +mx ip4:${IP} ~all`], [`default._domainkey.${domain}`]: [`v=DKIM1; k=rsa; p=${KEY}`], [`_dmarc.${domain}`]: ["v=DMARC1; p=quarantine"] },
  a: { [`mail.${domain}`]: [IP], [domain]: ["198.51.100.1"], "web2.bhx.zumedns.com": [IP] }, mx: { [domain]: [`mail.${domain}`] }, ptr: { [IP]: ["web2.bhx.zumedns.com"] }, list: {}, refuse: [], silent: [], asked: [],
});
const dnsOf = (w: World): MailDns => ({
  txt: async (n) => w.txt[n] ?? [], a: async (n) => w.a[n] ?? [], ptr: async (ip) => w.ptr[ip] ?? [],
  mx: async (n) => (w.mx[n] ?? []).map((exchange, i) => ({ priority: i * 10, exchange })),
  async list(name, zone, own) {
    w.asked.push(`${own ? "own " : ""}${name}`);
    if (w.silent.includes(zone)) throw failed();
    if (!own && w.refuse.includes(zone)) return ["127.255.255.254"];
    return w.list[name] ?? (TESTS[name] ? [TESTS[name]] : []);
  },
});

describe("SPF", () => {
  const spf = (w: Partial<World>, ip: string | null = IP) => readSpf("example.com", ip, dnsOf({ ...good(), ...w }));
  it("is read the way a receiving server does", async () => {
    const of = async (record: string, extra: Record<string, string[]> = {}, ip = IP) => (await spf({ txt: { "example.com": [record], ...extra } }, ip)).result;
    expect(await of("v=spf1 ip4:185.221.63.0/24 -all")).toBe("pass");
    expect(await of("v=spf1 ip4:185.221.64.0/24 -all")).toBe("fail");
    expect(await of("v=spf1 a:mail.example.com ~all")).toBe("pass");
    expect(await of("v=spf1 mx ~all")).toBe("pass");
    expect(await of("v=spf1 a ~all")).toBe("softfail");
    expect(await of("v=spf1 include:_spf.host.com ~all", { "_spf.host.com": [`v=spf1 ip4:${IP} -all`] })).toBe("pass");
    // What an include says no to is not a no for the whole record.
    expect(await of("v=spf1 include:_spf.host.com ?all", { "_spf.host.com": ["v=spf1 -all"] })).toBe("neutral");
    expect(await of("v=spf1 redirect=_spf.host.com", { "_spf.host.com": [`v=spf1 ip4:${IP} -all`] })).toBe("pass");
    expect(await of(`v=spf1 -ip4:${IP} +all`)).toBe("fail");
    expect((await spf({ txt: {} })).result).toBe("none");
  });
  it("counts every lookup, and doesn't run in circles", async () => {
    const txt: Record<string, string[]> = { "example.com": [`v=spf1 ${Array.from({ length: 6 }, (_, i) => `include:i${i}.com`).join(" ")} mx ~all`] };
    for (let i = 0; i < 6; i++) txt[`i${i}.com`] = ["v=spf1 a ~all"];
    expect((await spf({ txt })).lookups).toBe(13);
    expect(await spf({ txt: { "example.com": ["v=spf1 include:example.com ~all"] } })).toMatchObject({ result: "softfail" });
    expect(await spf({ txt: { "example.com": ["v=spf1 include:gone.com ~all"] } })).toMatchObject({ broken: ["gone.com"] });
  });
  it("suggests one record with everything in it", () => {
    expect(suggestSpf([], `ip4:${IP}`)).toBe(`v=spf1 mx ip4:${IP} ~all`);
    expect(suggestSpf(["v=spf1 a mx include:_spf.google.com -all"], `ip4:${IP}`)).toBe(`v=spf1 a mx include:_spf.google.com ip4:${IP} -all`);
    expect(suggestSpf(["v=spf1 a ~all", "v=spf1 a include:x.com ~all"], null)).toBe("v=spf1 a include:x.com ~all");
    expect(suggestSpf(["v=spf1 a include:gone.com"], null, ["gone.com"])).toBe("v=spf1 a ~all");
  });
});

describe("the DNS of a domain", () => {
  const box = { address: "info@example.com", incomingHost: "mail.example.com", outgoingHost: "mail.example.com" };
  const check = async (change: (w: World) => void = () => undefined, extra: Partial<Parameters<typeof checkAuth>[0]> = {}) => {
    const w = good();
    change(w);
    const items = await checkAuth({ box, ip: IP, test: null, dns: dnsOf(w), ...extra });
    return Object.fromEntries(items.map((i) => [i.key, i]));
  };
  it("is fine when everything is there", async () => {
    expect(Object.values(await check()).map((i) => [i.key, i.tone])).toEqual([["spf", "ok"], ["dkim", "ok"], ["dmarc", "ok"], ["ptr", "ok"], ["mx", "ok"]]);
  });
  it("says what is missing, with the record to add", async () => {
    const r = await check((w) => Object.assign(w, { txt: {}, ptr: {}, mx: {} }));
    expect(r.spf).toMatchObject({ tone: "bad", record: { type: "TXT", name: "example.com", value: `v=spf1 mx ip4:${IP} ~all` } });
    expect(r.dkim).toMatchObject({ tone: "bad", text: expect.stringContaining("default._domainkey") });
    expect(r.dmarc).toMatchObject({ tone: "bad", record: { name: "_dmarc.example.com", value: expect.stringMatching(/^v=DMARC1; p=none;/) } });
    expect(r.ptr).toMatchObject({ tone: "bad", record: { type: "PTR", name: IP, value: "mail.example.com" } });
    expect(r.mx).toMatchObject({ tone: "bad", record: { type: "MX", value: "10 mail.example.com" } });
  });
  it("sees a server that isn't allowed, two records, too many lookups and an open end", async () => {
    const spf = async (...records: string[]) => (await check((w) => (w.txt["example.com"] = records))).spf!;
    expect(await spf("v=spf1 ip4:1.2.3.4 -all")).toMatchObject({ tone: "bad", record: { value: `v=spf1 ip4:1.2.3.4 ip4:${IP} -all` } });
    expect((await spf("v=spf1 mx ~all", "v=spf1 a ~all")).text).toContain("2 SPF records");
    expect((await spf(`v=spf1 ${Array.from({ length: 11 }, (_, i) => `a:h${i}.com`).join(" ")} mx ~all`)).text).toContain("12 DNS lookups");
    expect(await spf("v=spf1 mx")).toMatchObject({ tone: "warn", record: { value: "v=spf1 mx ~all" } });
    expect((await spf("v=spf1 mx +all")).tone).toBe("warn");
  });
  it("knows the big companies by their name", async () => {
    const google = { ...box, incomingHost: "imap.gmail.com", outgoingHost: "smtp.gmail.com" };
    const r = await check((w) => { w.txt["example.com"] = ["v=spf1 mx ~all"]; w.mx["example.com"] = ["aspmx.l.google.com"]; }, { box: google, ip: null });
    expect(r.spf).toMatchObject({ tone: "bad", record: { value: "v=spf1 mx include:_spf.google.com ~all" } });
    expect([r.ptr!.tone, r.mx!.tone]).toEqual(["ok", "ok"]);
  });
  it("checks the key itself, and the one a real email used first", async () => {
    expect(dkimProblem(`v=DKIM1; k=rsa; p=${KEY}`)).toBeNull();
    expect(dkimProblem("v=DKIM1; p=")).toContain("switched off");
    expect(dkimProblem(`v=DKIM1; p=${KEY.slice(0, 100)}`)).toContain("damaged");
    expect((await check((w) => (w.txt["default._domainkey.example.com"] = ["v=DKIM1; p="]))).dkim!.tone).toBe("bad");
    const moved = (w: World) => { w.txt["s2026._domainkey.example.com"] = w.txt["default._domainkey.example.com"]!; delete w.txt["default._domainkey.example.com"]; };
    expect((await check(moved)).dkim!.tone).toBe("bad");
    expect((await check(moved, { test: { folder: "inbox", dkim: "pass", selector: "s2026", dkimDomain: "example.com" } })).dkim).toMatchObject({ tone: "ok", text: expect.stringContaining("s2026") });
  });
  it("DMARC: the policy of the main domain counts for one under it, and needs SPF or DKIM", async () => {
    expect((await check((w) => (w.txt["_dmarc.example.com"] = ["v=DMARC1; p=none"]))).dmarc!.text).toContain("only watches");
    expect((await check((w) => { w.txt["example.com"] = ["v=spf1 -all"]; delete w.txt["default._domainkey.example.com"]; })).dmarc).toMatchObject({ tone: "bad", text: expect.stringContaining("neither SPF nor DKIM") });
    const under = await checkAuth({ box: { ...box, address: "info@shop.example.com" }, ip: IP, test: null, dns: dnsOf(good()) });
    expect(under.find((i) => i.key === "dmarc")!.text).toContain("quarantine");
  });
  it("a name that doesn't point back, another mail server, and DNS that is silent", async () => {
    expect((await check((w) => (w.a["web2.bhx.zumedns.com"] = ["1.1.1.1"]))).ptr!.tone).toBe("warn");
    expect((await check((w) => { w.mx["example.com"] = ["mx.filter.net"]; w.a["mx.filter.net"] = ["9.9.9.9"]; })).mx!.tone).toBe("warn");
    const dead = { ...dnsOf(good()), txt: async () => { throw failed(); } };
    expect((await checkAuth({ box, ip: IP, test: null, dns: dead })).map((i) => i.tone)).toEqual(["off", "off", "off", "ok", "ok"]);
  });
});

describe("blocklists", () => {
  const states = async (w: World, kind: "ip" | "domain" = "ip", target = IP, key = "") => Object.fromEntries((await blocklists(dnsOf(w), key)(kind, target)).map((l) => [l.list, l]));
  it("tells what a listing means, and where to ask for the removal", async () => {
    const w = good();
    w.list[`${REVERSED}.zen.spamhaus.org`] = ["127.0.0.4"];
    w.list["example.com.multi.uribl.com"] = ["127.0.0.4"];
    w.list["example.com.dbl.spamhaus.org"] = ["127.0.1.102"];
    const [ip, domain] = [await states(w), await states(w, "domain", "example.com")];
    expect(ip["Spamhaus ZEN"]).toMatchObject({ state: "listed", meaning: expect.stringContaining("hacked"), link: expect.stringContaining(IP) });
    expect(ip.SpamCop).toEqual({ list: "SpamCop", target: IP, state: "clean" });
    // Grey only means newsletters.
    expect(domain.URIBL!.state).toBe("clean");
    expect(domain["Spamhaus DBL"]).toMatchObject({ state: "listed", meaning: expect.stringContaining("hacked") });
  });
  it("a refused question is never a listing, and we ask the list itself then", async () => {
    const w = good();
    w.refuse = ["zen.spamhaus.org"];
    w.list[`${REVERSED}.zen.spamhaus.org`] = ["127.0.0.2"];
    expect((await states(w))["Spamhaus ZEN"]!.state).toBe("listed");
    expect(w.asked).toContain(`own ${REVERSED}.zen.spamhaus.org`);
    // Refused both ways, or a resolver that says "no such name" to everything.
    for (const code of ["127.255.255.254", "127.255.255.255", "127.255.255.252"]) {
      const all: MailDns = { ...dnsOf(good()), list: async () => [code] };
      expect((await blocklists(all)("ip", IP)).map((l) => l.state)).toEqual(Array(5).fill("unknown"));
    }
    expect((await blocklists({ ...dnsOf(good()), list: async () => [] })("domain", "example.com")).every((l) => l.state === "unknown")).toBe(true);
    // After a good start it refuses.
    const late: MailDns = { ...dnsOf(good()), list: async (n) => (TESTS[n] ? [TESTS[n]] : ["127.255.255.255"]) };
    expect((await blocklists(late)("ip", IP)).every((l) => l.state === "unknown")).toBe(true);
  });
  it("uses the key of Spamhaus when there is one", async () => {
    const w = good();
    w.list["2.0.0.127.fakekey.zen.dq.spamhaus.net"] = ["127.0.0.2"];
    w.list[`${REVERSED}.fakekey.zen.dq.spamhaus.net`] = ["127.0.0.3"];
    expect((await states(w, "ip", IP, "fakekey"))["Spamhaus ZEN"]!.state).toBe("listed");
  });
});

const GMAIL = [
  "Delivered-To: seed@gmail.com", "Received: from web2.bhx.zumedns.com (web2.bhx.zumedns.com. [185.221.63.17])", "        by mx.google.com with ESMTPS id x", "Received-SPF: pass (google.com: domain of info@example.com designates 185.221.63.17 as permitted sender) client-ip=185.221.63.17;",
  "Authentication-Results: mx.google.com;", "       dkim=pass header.i=@example.com header.s=default header.b=abc;", "       spf=pass (google.com: domain of info@example.com designates 185.221.63.17 as permitted sender) smtp.mailfrom=info@example.com;", "       dmarc=pass (p=NONE sp=NONE dis=NONE) header.from=example.com",
  "Authentication-Results: evil.example; dkim=fail; spf=fail; dmarc=fail", "DKIM-Signature: v=1; a=rsa-sha256; d=example.com; s=default; b=abc", "X-Spam-Status: No, score=2.1",
].join("\r\n");

it("reads what the receiving server wrote", () => {
  expect(readHeaders(`${GMAIL}\r\n\r\nAuthentication-Results: in the body`)).toEqual({ spf: "pass", dkim: "pass", dmarc: "pass", selector: "default", dkimDomain: "example.com", ip: IP, score: "2.1" });
  expect(readHeaders("Authentication-Results: mx.x.com; spf=softfail smtp.mailfrom=a@b.c; dmarc=fail\r\nReceived: from a ([10.0.0.1])\r\nReceived: from b ([198.41.0.4])")).toEqual({ spf: "fail", dkim: "none", dmarc: "fail", ip: "198.41.0.4" });
  expect(readHeaders("Subject: nothing")).toEqual({});
  expect(testLabel({ folder: "inbox", spf: "pass", dkim: "pass", dmarc: "pass" })).toEqual({ tone: "ok", text: "Inbox · SPF/DKIM/DMARC pass" });
  expect(testLabel({ folder: "spam", spf: "pass", dkim: "fail", dmarc: "pass" })).toEqual({ tone: "bad", text: "Spam · DKIM fail" });
});

describe("a real email to our own inbox", () => {
  const MAIL_PASS = "fake-mail-pass-1";
  const SEED_PASS = "fake-seed-pass-1";
  const running: MailServer[] = [];
  afterEach(async () => void (await Promise.all(running.splice(0).map((s) => s.close()))));
  let folders: Folder;
  let lands: string | null;
  let smtp: MailServer;
  let imap: MailServer;
  beforeEach(async () => {
    folders = { INBOX: [{ uid: 1, headers: "Subject: something else\r\n\r\n" }], Junk: [] };
    lands = "INBOX";
    smtp = await smtpServer(MAIL_PASS, { onMail: (mail) => lands && folders[lands]!.push({ uid: 50, headers: `${GMAIL}\r\n${mail.split("\r\n\r\n")[0]}\r\n\r\n` }) });
    imap = await imapServer({ password: SEED_PASS, folders: () => folders });
    running.push(smtp, imap);
  });
  const seed = () => ({ address: "seed@example.net", username: "", host: "imap.example.net", port: imap.port, inbox: "INBOX", spam: "Junk", password: SEED_PASS });
  const box = () => ({ address: "info@example.com", username: "info@example.com", incomingType: "imap" as const, incomingHost: "", incomingPort: 993, incomingSecurity: "ssl" as const, outgoingHost: "mail.example.com", outgoingPort: smtp.port, outgoingSecurity: "none" as const });
  const fast = { resolve: async () => "127.0.0.1", waitMs: 2_000, pollMs: 50, totalMs: 300, security: "none" as const };

  it("lands in the inbox or in spam, and is taken away", async () => {
    expect(await sendAndLook(box(), MAIL_PASS, seed(), fast)).toMatchObject({ folder: "inbox", dkim: "pass", selector: "default", ip: IP });
    expect(folders.INBOX).toHaveLength(1);
    expect(folders.INBOX![0]!.uid).toBe(1);
    lands = "Junk";
    expect(await sendAndLook(box(), MAIL_PASS, seed(), fast)).toMatchObject({ folder: "spam" });
    expect(folders.Junk).toEqual([]);
    const sent = smtp.seen.join("\n");
    expect(sent).toContain("MAIL FROM:<info@example.com>");
    expect(sent).toContain("RCPT TO:<seed@example.net>");
    lands = null;
    expect(await sendAndLook(box(), MAIL_PASS, seed(), fast)).toEqual({ folder: "missing" });
  });
  it("says who the problem is with, and sends nothing when our inbox doesn't open", async () => {
    expect(await sendAndLook(box(), "fake-wrong", seed(), fast)).toMatchObject({ folder: null, error: { where: "mailbox", part: { kind: "auth" } } });
    smtp.seen.length = 0;
    const closed = await sendAndLook(box(), MAIL_PASS, { ...seed(), password: "fake-other" }, fast);
    expect(closed).toMatchObject({ folder: null, error: { where: "seed", part: { kind: "auth" } } });
    expect(JSON.stringify(closed)).not.toContain("fake-other");
    expect(smtp.seen).toEqual([]);
    // Private addresses are never opened.
    expect(await sendAndLook(box(), MAIL_PASS, { ...seed(), host: "127.0.0.1" }, { waitMs: 1_000 })).toMatchObject({ error: { where: "seed", part: { kind: "private" } } });
  });
  it("the settings page checks the login and the folders", async () => {
    expect(await checkSeed(seed(), fast)).toBeNull();
    expect(await checkSeed({ ...seed(), spam: "Spam" }, fast)).toContain("no folder called Spam");
    expect(await checkSeed({ ...seed(), password: "fake-x" }, fast)).toContain("password");
  });

  describe("asked for by a person", () => {
    let ws: Awaited<ReturnType<typeof setupWorkspace>>;
    let owner: CurrentUser;
    let id: string;
    const yes = { confirmed: true };
    const row = async () => (await db.select().from(siteMailboxes).where(eq(siteMailboxes.id, id)))[0]!;
    const save = (extra = {}) => saveSeedInbox(owner, { address: "seed@example.net", host: "imap.example.net", port: String(imap.port), inbox: "INBOX", spam: "Junk", secret: SEED_PASS, ...extra }, yes);
    beforeEach(async () => {
      ws = await setupWorkspace();
      owner = ws.owner.ctx;
      const site = await addSite(owner, "example.com");
      id = (await addMailboxes(owner, site.id, [{ address: "info@example.com", password: MAIL_PASS, webmailUrl: null, outgoingHost: "mail.example.com", outgoingPort: smtp.port, outgoingSecurity: "none" }]))[0]!;
    });
    const work = () => runSpamTests(ws.workspace.id, { seed: fast, dns: dnsOf(good()) });

    it("the worker sends it once, writes down the answer, and never a password", async () => {
      await expect(requestSpamTest(owner, id)).rejects.toThrow("set up the spam test inbox");
      await save();
      const dev = (await ws.add("developer")).ctx;
      await expect(requestSpamTest(dev, id)).rejects.toThrow("weren't given this mailbox");
      await requestSpamTest(owner, id);
      await expect(requestSpamTest(owner, id)).rejects.toThrow("running already");
      expect((await Promise.all([work(), work()])).sort()).toEqual([0, 1]);
      expect(await row()).toMatchObject({ spamTestState: "done", spamTest: { folder: "inbox", selector: "default" }, spamCheck: { ip: IP } });
      expect(smtp.seen.filter((l) => l === "DATA")).toHaveLength(1);
      await expect(requestSpamTest(owner, id)).rejects.toThrow("every 10 minutes");
      const kept = JSON.stringify([await row(), await listMailboxes(owner), await spamSettings(owner), await db.select().from(activityLog).where(eq(activityLog.workspaceId, ws.workspace.id)).orderBy(activityLog.createdAt)]);
      for (const secret of [MAIL_PASS, SEED_PASS]) expect(kept).not.toContain(secret);
    });
    it("one that was cut off isn't sent again", async () => {
      await save();
      await db.update(siteMailboxes).set({ spamTestState: "running", spamTestAt: new Date(Date.now() - 10 * 60_000) }).where(eq(siteMailboxes.id, id));
      expect(await work()).toBe(0);
      expect((await row()).spamTestState).toBe("failed");
      expect(smtp.seen).toEqual([]);
    });
    it("the inbox is saved encrypted, and its password stays with its server", async () => {
      await expect(saveSeedInbox((await ws.add("developer")).ctx, {}, yes)).rejects.toThrow();
      await expect(saveSeedInbox(owner, { port: "993", inbox: "INBOX", spam: "Junk" }, { confirmed: false })).rejects.toThrow();
      await save({ secret: "abcd efgh ijkl mnop" });
      expect((await seedInbox(ws.workspace.id))!.password).toBe("abcdefghijklmnop");
      await expect(save({ secret: "", host: "imap.elsewhere.net" })).rejects.toThrow("The saved password is for imap.example.net");
      await save({ secret: "", spam: "Spam" });
      expect(await seedInbox(ws.workspace.id)).toMatchObject({ spam: "Spam", password: "abcdefghijklmnop" });
      await expect(saveSpamhausKey(owner, "not a key!", yes)).rejects.toThrow("DQS key");
    });
  });
});

describe("every day", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser;
  let w: World;
  const box = (address: string): MailboxInput => ({ address, webmailUrl: null, incomingHost: "mail.example.com", outgoingHost: "mail.example.com" });
  const daily = () => checkAllSpam({ workspaceId: ws.workspace.id, signal: new AbortController().signal }, { dns: dnsOf(w) });
  const news = () => db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.type, "vault.mail_listed"))).orderBy(events.createdAt);
  beforeEach(async () => {
    ws = await setupWorkspace();
    owner = ws.owner.ctx;
    w = good();
  });

  it("tells people once when something gets on a list, and closes it when it is off", async () => {
    const site = await addSite(owner, "example.com");
    const [id] = await addMailboxes(owner, site.id, [box("info@example.com"), box("sales@example.com")]);
    const [dev, designer] = [await ws.add("developer"), await ws.add("designer")];
    expect(await daily()).toEqual({ processed: 2, errors: [] });
    // Both send with the same server, which is asked about once.
    expect(w.asked.filter((a) => a === `${REVERSED}.bl.spamcop.net`)).toHaveLength(1);
    expect(await siteSpam(owner, site.id)).toMatchObject({ mailboxes: 2, tone: "ok", text: "Set up well, and on no blocklist" });
    expect(await news()).toEqual([]);

    w.list[`${REVERSED}.bl.spamcop.net`] = ["127.0.0.2"];
    await daily();
    await daily();
    expect(await news()).toMatchObject([{ severity: "warning", siteId: site.id, payload: { target: IP, lists: ["SpamCop"], sites: 1 } }]);
    const told = (await db.select().from(inboxItems).where(and(eq(inboxItems.workspaceId, ws.workspace.id), eq(inboxItems.kind, "vault.mail_listed")))).map((i) => i.userId);
    expect(told).toContain(dev.user.id);
    expect(told).not.toContain(designer.user.id);
    expect(await siteSpam(owner, site.id)).toMatchObject({ tone: "bad", text: "On a blocklist: SpamCop" });

    // The list is silent: it is still listed as far as we know.
    w.silent = ["bl.spamcop.net"];
    await daily();
    expect((await news())[0]!.resolvedAt).toBeNull();
    w.silent = [];
    w.list[`${REVERSED}.zen.spamhaus.org`] = ["127.0.0.3"];
    await daily();
    expect(await news()).toMatchObject([{ resolvedAt: expect.any(Date) }, { severity: "critical", resolvedAt: null, payload: { lists: expect.arrayContaining(["Spamhaus ZEN", "SpamCop"]) } }]);
    w.list = {};
    await daily();
    expect((await news()).every((e) => e.resolvedAt)).toBe(true);
    await saveMailbox(owner, id!, { ...box("info@example.com"), outgoingHost: "other.example.com" });
    expect((await listMailboxes(owner)).find((b) => b.id === id)).toMatchObject({ spamCheck: null, spamCheckedAt: null });
  });

  it("a server of several sites is one problem, and the technical people of each site hear about it", async () => {
    const [one, two] = [await addSite(owner, "example.com"), await addSite(owner, "second.com")];
    await addMailboxes(owner, one.id, [box("info@example.com")]);
    await addMailboxes(owner, two.id, [box("info@second.com")]);
    const designer = await ws.add("designer");
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: two.id, userId: designer.user.id, responsibility: "technical", responsibilities: ["technical"] });
    w.list[`${REVERSED}.psbl.surriel.com`] = ["127.0.0.2"];
    await daily();
    expect(await news()).toMatchObject([{ siteId: null, payload: { target: IP, sites: 2 } }]);
    const told = await db.select().from(inboxItems).where(and(eq(inboxItems.workspaceId, ws.workspace.id), eq(inboxItems.kind, "vault.mail_listed")));
    expect(told.filter((i) => i.userId === designer.user.id)).toHaveLength(1);
  });

  it("can be asked for now, and what nobody sends with any more is forgotten", async () => {
    const site = await addSite(owner, "example.com");
    const [id] = await addMailboxes(owner, site.id, [box("info@example.com")]);
    const found = await checkSpam(owner, id!, { dns: dnsOf(w) });
    expect(found.label).toMatchObject({ tone: "ok" });
    for (let i = 0; i < 2; i++) await checkSpam(owner, id!, { dns: dnsOf(w) });
    await expect(checkSpam(owner, id!, { dns: dnsOf(w) })).rejects.toThrow("Too many checks");
    await expect(checkSpam((await setupWorkspace()).owner.ctx, id!, { dns: dnsOf(w) })).rejects.toThrow("not found");
    await saveMailbox(owner, id!, { ...box("info@example.org"), outgoingHost: "" });
    await daily();
    expect((await db.select().from(mailListings).where(eq(mailListings.workspaceId, ws.workspace.id))).map((l) => l.target)).toEqual(["example.org"]);
  });
});
