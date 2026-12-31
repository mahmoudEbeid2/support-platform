import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { setItemAccess } from "@/modules/vault/items";
import { tryLogin, type LoginDeps } from "@/modules/vault/login/connect";
import { explainLogin, type Tried } from "@/modules/vault/login/explain";
import { testAllLogins, testMailbox, testTyped } from "@/modules/vault/login/service";
import { loginError, loginText, loginWorks, passwordVerdict, type LoginResult, type MailSettings } from "@/modules/vault/login/words";
import { addMailboxes, listMailboxes, mailboxInput, saveMailbox, type MailboxInput } from "@/modules/vault/mailboxes";
import { siteMailboxes } from "@/modules/vault/schema";
import { searchVault } from "@/modules/vault/search";
import { addSite, setupWorkspace } from "./helpers";
import { imapServer, popServer, silentServer, smtpServer, type MailServer } from "./mail-servers";

const PASSWORD = "fake-mail-pass-1";
const running: MailServer[] = [];
const up = async (s: Promise<MailServer>) => {
  running.push(await s);
  return running.at(-1)!;
};
afterEach(async () => void (await Promise.all(running.splice(0).map((s) => s.close()))));
const here: LoginDeps = { resolve: async () => "127.0.0.1", waitMs: 2_000 };
const settings = (extra: Partial<MailSettings> = {}): MailSettings => ({
  address: "info@example.com", username: "info@example.com", incomingType: "imap", incomingHost: "mail.example.com", incomingPort: 993, incomingSecurity: "none", outgoingHost: "mail.example.com", outgoingPort: 465, outgoingSecurity: "none", ...extra,
});

describe("logging in", () => {
  it("works with IMAP and SMTP, and reads how full the mailbox is", async () => {
    const [imap, smtp] = [await up(imapServer({ password: PASSWORD, quota: [512_000, 1_024_000] })), await up(smtpServer(PASSWORD))];
    const { result, quota } = await tryLogin(settings({ incomingPort: imap.port, outgoingPort: smtp.port }), PASSWORD, here);
    expect(result).toMatchObject({ incoming: { kind: "works" }, outgoing: { kind: "works" } });
    expect(quota).toEqual({ used: 500, limit: 1000 });
    // No email was sent.
    expect(smtp.seen.join()).not.toMatch(/MAIL FROM|DATA/);
  });

  it("works with POP3, and a server that isn't set is left out", async () => {
    const pop = await up(popServer(PASSWORD));
    const pop3 = settings({ incomingType: "pop3", incomingPort: pop.port, outgoingHost: "" });
    const good = await tryLogin(pop3, PASSWORD, here);
    expect(good).toMatchObject({ result: { incoming: { kind: "works" }, outgoing: { kind: "off" } }, quota: null });
    expect(loginWorks(good.result)).toBe(true);
    expect((await tryLogin(pop3, "fake-wrong", here)).result.incoming.kind).toBe("auth");
    // A line break in the password never becomes a command.
    pop.seen.length = 0;
    expect((await tryLogin(pop3, "x\r\nDELE 1", here)).result.incoming.kind).toBe("auth");
    expect(pop.seen).toEqual([]);
  });

  it("tells a wrong password from a server that doesn't answer or isn't there, and never repeats the password", async () => {
    const [imap, smtp, silent] = [await up(imapServer({ password: PASSWORD })), await up(smtpServer(PASSWORD)), await up(silentServer())];
    const wrong = await tryLogin(settings({ incomingPort: imap.port, outgoingPort: smtp.port }), "fake-wrong-pass", here);
    expect(wrong.result).toMatchObject({ incoming: { kind: "auth" }, outgoing: { kind: "auth" } });
    expect(JSON.stringify(wrong)).not.toContain("fake-wrong-pass");
    const late = await tryLogin(settings({ incomingPort: silent.port, outgoingPort: silent.port }), PASSWORD, { ...here, waitMs: 400 });
    expect(late.result).toMatchObject({ incoming: { kind: "timeout" }, outgoing: { kind: "timeout" } });
    const gone = running.pop()!;
    await gone.close();
    const refused = await tryLogin(settings({ incomingPort: gone.port, outgoingPort: gone.port }), PASSWORD, here);
    expect(refused.result).toMatchObject({ incoming: { kind: "connect", hint: expect.stringContaining("port 993 with SSL/TLS") }, outgoing: { kind: "connect", hint: expect.stringContaining("port 465 with SSL/TLS") } });
    // STARTTLS was asked for and isn't there: the password stays here.
    smtp.seen.length = 0;
    const plain = await tryLogin(settings({ incomingHost: "", outgoingPort: smtp.port, outgoingSecurity: "starttls" }), PASSWORD, here);
    expect(plain.result.outgoing.kind).toBe("tls");
    expect(smtp.seen.join()).not.toContain("AUTH");
  });

  it("never connects to a private address", async () => {
    const imap = await up(imapServer({ password: PASSWORD }));
    for (const host of ["127.0.0.1", "localhost", "10.0.0.5", "169.254.169.254"]) {
      const { result } = await tryLogin(settings({ incomingHost: host, incomingPort: imap.port, outgoingHost: host, outgoingPort: imap.port }), PASSWORD, { waitMs: 2_000 });
      expect(result, host).toMatchObject({ incoming: { kind: "private" }, outgoing: { kind: "private" } });
    }
    expect(imap.seen).toEqual([]);
  });
});

it("explains what real servers answer", () => {
  const t: Tried = { protocol: "imap", host: "mail.example.com", port: 993, security: "ssl", username: "info@example.com" };
  const error = (message: string, extra = {}) => Object.assign(new Error(message), extra);
  const altnames = "Hostname/IP does not match certificate's altnames: Host: mail.example.com. is not in the cert's altnames: DNS:*.zumedns.com, DNS:web2.bhx.zumedns.com";
  expect(explainLogin(error(altnames, { code: "ESOCKET" }), t)).toEqual({ kind: "tls", hint: "The certificate is for web2.bhx.zumedns.com. Use that host, or mail.example.com once it has its own certificate." });
  expect(explainLogin(error("certificate has expired", { code: "CERT_HAS_EXPIRED" }), t)).toMatchObject({ kind: "tls", hint: expect.stringContaining("expired") });
  expect(explainLogin(error("self-signed certificate", { code: "ESOCKET" }), t).kind).toBe("tls");
  expect(explainLogin(error("ssl3_get_record:wrong version number"), { ...t, port: 143 })).toEqual({ kind: "tls", hint: "The security doesn't fit port 143. Try port 993 with SSL/TLS." });
  expect(explainLogin(error("getaddrinfo ENOTFOUND mail.example.com", { code: "ENOTFOUND" }), t)).toEqual({ kind: "connect", hint: "There is no server called mail.example.com. Check the name." });
  expect(explainLogin(error("Command failed", { authenticationFailed: true }), { ...t, host: "imap.gmail.com" }).hint).toContain("App Password");
  expect(explainLogin(error("Command failed", { authenticationFailed: true }), { ...t, username: "info" }).hint).toContain("whole email address");
  expect(explainLogin(error("Too many simultaneous connections"), t).kind).toBe("busy");
  expect(explainLogin(error("hm"), t).kind).toBe("other");
});

it("judges the password by whoever looked at it", () => {
  const r = (incoming: LoginResult["incoming"]["kind"], outgoing: LoginResult["incoming"]["kind"]): LoginResult => ({ incoming: { kind: incoming }, outgoing: { kind: outgoing } });
  expect([r("works", "auth"), r("auth", "timeout"), r("connect", "timeout"), r("off", "works")].map(passwordVerdict)).toEqual(["works", "wrong", null, "works"]);
  expect([r("works", "auth"), r("off", "off"), r("works", "works")].map(loginError)).toEqual(["auth", "off", null]);
  expect(loginText(r("works", "auth"))).toBe("Incoming: works. Outgoing: wrong username or password.");
});

describe("mailboxes that are saved", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser;
  let site: Awaited<ReturnType<typeof addSite>>;
  let imap: MailServer;
  let smtp: MailServer;
  let accepts: { password: string };
  const box = (address = "info@example.com", extra: Partial<MailboxInput> = {}): MailboxInput => ({ address, password: PASSWORD, webmailUrl: null, incomingHost: "mail.example.com", outgoingHost: "mail.example.com", incomingSecurity: "none", outgoingSecurity: "none", incomingPort: imap.port, outgoingPort: smtp.port, ...extra });
  const row = async (id: string) => (await db.select().from(siteMailboxes).where(eq(siteMailboxes.id, id)))[0]!;
  const news = () => db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.type, "vault.mailbox_login"))).orderBy(events.createdAt);
  const daily = (deps = here) => testAllLogins({ workspaceId: ws.workspace.id, signal: new AbortController().signal }, deps);
  beforeEach(async () => {
    ws = await setupWorkspace();
    owner = ws.owner.ctx;
    site = await addSite(owner, "example.com");
    accepts = { password: PASSWORD };
    imap = await up(imapServer({ get password() { return accepts.password; }, quota: [900 * 1024, 1000 * 1024] }));
    smtp = await up(smtpServer(PASSWORD));
  });

  it("are tested with what is saved, and it is written down without the password", async () => {
    const spies = (["log", "error", "warn", "info"] as const).map((k) => vi.spyOn(console, k));
    const [id] = await addMailboxes(owner, site.id, [box()]);
    expect((await listMailboxes(owner))[0]).toMatchObject({ canTest: true, loginStatus: null });
    expect((await searchVault(owner)).find((g) => g.label === "Mailboxes")!.items).toMatchObject([{ test: id }]);
    expect(loginWorks((await testMailbox(owner, id!, here)).result)).toBe(true);
    expect(await row(id!)).toMatchObject({ loginStatus: "works", loginError: null, loginPassword: "works", quotaUsedMb: 900, quotaLimitMb: 1000, quotaSource: "imap", quotaLevel: 85 });
    accepts.password = "fake-other";
    await testMailbox(owner, id!, here);
    const log = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, ws.workspace.id), eq(activityLog.action, "mailbox.test"))).orderBy(activityLog.createdAt);
    expect(log.map((l) => [l.targetName, l.data])).toEqual([["info@example.com", { result: "works" }], ["info@example.com", { result: "failed: auth" }]]);
    const kept = JSON.stringify([log, await row(id!), await listMailboxes(owner), await db.select().from(events).where(eq(events.workspaceId, ws.workspace.id)).orderBy(events.createdAt), spies.map((s) => s.mock.calls)]);
    expect(kept).not.toContain(PASSWORD);
    for (const s of spies) s.mockRestore();
  });

  it("only by the people who may open it, or who manage them", async () => {
    const [id] = await addMailboxes(owner, site.id, [box()]);
    const [dev, admin] = [(await ws.add("developer")).ctx, (await ws.add("admin")).ctx];
    await expect(testMailbox(dev, id!, here)).rejects.toThrow("weren't given this mailbox");
    expect((await listMailboxes(dev))[0]).toMatchObject({ canTest: false });
    await setItemAccess(owner, { type: "mailbox", id: id! }, { userIds: [dev.id], teamIds: [] });
    expect(loginWorks((await testMailbox(dev, id!, here)).result)).toBe(true);
    expect(loginWorks((await testMailbox(admin, id!, here)).result)).toBe(true);
    await expect(testTyped(dev, id!, mailboxInput.parse(box()), { deps: here })).rejects.toThrow();
    await expect(testMailbox((await setupWorkspace()).owner.ctx, id!, here)).rejects.toThrow("not found");
    // The saved password isn't sent to another server by someone who can't see it.
    const elsewhere = box("info@example.com", { password: undefined, incomingHost: "mine.example.net" });
    await expect(testTyped(admin, id!, mailboxInput.parse(elsewhere), { deps: here })).rejects.toThrow("Type the password again");
    await expect(saveMailbox(admin, id!, elsewhere)).rejects.toThrow("Type the password again");
    await saveMailbox(owner, id!, elsewhere);
  });

  it("not too often", async () => {
    const [id] = await addMailboxes(owner, site.id, [box()]);
    for (let i = 0; i < 3; i++) await testMailbox(owner, id!, here);
    await expect(testMailbox(owner, id!, here)).rejects.toThrow("Too many tests");
    await expect(testTyped(owner, null, mailboxInput.parse(box()), { deps: here })).rejects.toThrow("Too many tests");
    // Seven more of other mailboxes, and that is ten in this minute.
    for (let i = 0; i < 7; i++) await testTyped(owner, null, mailboxInput.parse(box(`x${i}@example.com`)), { deps: here });
    await expect(testTyped(owner, null, mailboxInput.parse(box("y@example.com")), { deps: here })).rejects.toThrow("Too many tests");
  });

  it("are tested before they are saved, and keep what the test said", async () => {
    const good = await testTyped(owner, null, mailboxInput.parse(box()), { onlyIfChanged: true, deps: here });
    const [id] = await addMailboxes(owner, site.id, [box()], [good]);
    expect(await row(id!)).toMatchObject({ loginStatus: "works", quotaUsedMb: 900 });
    // Nothing about the login changed: no test, and it stays as it was.
    const same = { ...box(), password: undefined, provider: "Natro" };
    expect(await testTyped(owner, id!, mailboxInput.parse(same), { onlyIfChanged: true, deps: here })).toBeNull();
    await saveMailbox(owner, id!, same);
    expect(await row(id!)).toMatchObject({ loginStatus: "works" });
    // "Save anyway".
    const bad = await testTyped(owner, id!, mailboxInput.parse(box("info@example.com", { password: "fake-new" })), { onlyIfChanged: true, deps: here });
    expect(loginWorks(bad!.result)).toBe(false);
    await saveMailbox(owner, id!, box("info@example.com", { password: "fake-new" }), bad);
    expect(await row(id!)).toMatchObject({ loginStatus: "failed", loginError: "auth" });
    // Changed without a test: what we knew was about the old one.
    await saveMailbox(owner, id!, box("info@example.com", { incomingPort: 1 }));
    expect(await row(id!)).toMatchObject({ loginStatus: null, loginResult: null, loginTestedAt: null });
    expect(await testTyped(owner, null, mailboxInput.parse(box("n@example.com", { password: undefined })), { deps: here })).toBeNull();
  });

  it("the daily test tells people once, and only when the password stopped working", async () => {
    const dev = await ws.add("developer");
    const designer = await ws.add("designer");
    const [id, never] = await addMailboxes(owner, site.id, [box(), box("never@example.com", { password: "fake-never" })]);
    expect(await daily()).toEqual({ processed: 2, errors: [] });
    expect(await row(never!)).toMatchObject({ loginStatus: "failed", loginPassword: "wrong" });
    // Off for a while: that says nothing about the password.
    await daily({ resolve: async () => { throw Object.assign(new Error("x"), { code: "ENOTFOUND" }); } });
    expect(await row(id!)).toMatchObject({ loginStatus: "failed", loginError: "connect", loginPassword: "works" });
    expect(await news()).toEqual([]);
    accepts.password = "fake-changed";
    await db.update(siteMailboxes).set({ outgoingHost: "" }).where(eq(siteMailboxes.id, id!));
    await daily();
    await daily();
    expect(await news()).toMatchObject([{ severity: "warning", resolvedAt: null, payload: { address: "info@example.com", mailboxId: id } }]);
    const told = await db.select().from(inboxItems).where(and(eq(inboxItems.workspaceId, ws.workspace.id), eq(inboxItems.kind, "vault.mailbox_login")));
    expect(told.map((i) => i.userId)).toContain(dev.user.id);
    expect(told.map((i) => i.userId)).not.toContain(designer.user.id);
    accepts.password = PASSWORD;
    await daily();
    expect((await news())[0]!.resolvedAt).not.toBeNull();
  });
});
