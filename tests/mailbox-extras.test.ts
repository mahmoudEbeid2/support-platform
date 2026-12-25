import { and, eq, like } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import type { Fetcher } from "@/core/http/safe-fetch";
import { inboxItems } from "@/core/inbox/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { users } from "@/core/users/schema";
import { listVaultEvents } from "@/modules/vault/audit";
import { addMailboxes, listMailboxes, saveMailbox, type MailboxInput } from "@/modules/vault/mailboxes";
import { askCpanel, refreshQuotas } from "@/modules/vault/quota";
import { siteMailboxes, vaultAccounts, vaultShares } from "@/modules/vault/schema";
import { getAccount, saveAccount, type AccountInput } from "@/modules/vault/service";
import { setupText } from "@/modules/vault/setup-text";
import { createShare, openShare, openShares, revokeShare } from "@/modules/vault/shares";
import { addSite, setupWorkspace } from "./helpers";

const PASSWORD = "fake-mail-pass-1";
const TOKEN = "fake-cpanel-token";
let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let owner: CurrentUser;
let site: Awaited<ReturnType<typeof addSite>>;
const box = (address: string, extra: Partial<MailboxInput> = {}): MailboxInput => ({ address, password: PASSWORD, webmailUrl: null, ...extra });
const yes = { confirmed: true };
beforeEach(async () => {
  ws = await setupWorkspace();
  owner = { ...ws.owner.ctx, twoFactor: { on: true, required: true } };
  site = await addSite(owner, "mail.example.com");
});

it("the setup instructions say everything but the password", async () => {
  await addMailboxes(owner, site.id, [box("info@mail.example.com", { incomingHost: "in.example.com", outgoingHost: "out.example.com", outgoingPort: 587, outgoingSecurity: "starttls" })]);
  const [m] = await listMailboxes(owner, { siteId: site.id });
  for (const language of ["en", "ar", "tr"] as const) {
    const text = setupText(m!, language);
    for (const part of ["info@mail.example.com", "in.example.com", "993", "out.example.com", "587", "STARTTLS"]) expect(text).toContain(part);
    expect(text).not.toContain(PASSWORD);
  }
});

describe("share links", () => {
  const ip = () => `10.9.${Math.floor(Math.random() * 255)}.${Math.floor(Math.random() * 255)}`;
  const tokenOf = (url: string) => new URL(url).hash.slice(1);
  let ref: { type: "mailbox"; id: string };
  beforeEach(async () => {
    const [id] = await addMailboxes(owner, site.id, [box("info@mail.example.com")]);
    ref = { type: "mailbox", id: id! };
  });

  it("show the login once, and tell who made it", async () => {
    const { url, pin } = await createShare(owner, ref, { hours: 24, pin: false }, yes);
    expect(pin).toBeNull();
    const token = tokenOf(url);
    const [row] = await db.select().from(vaultShares).where(eq(vaultShares.itemId, ref.id));
    expect(row!.expiresAt.getTime() - Date.now()).toBeGreaterThan(23.9 * 3_600_000);
    expect(row!.expiresAt.getTime() - Date.now()).toBeLessThan(24.1 * 3_600_000);
    // What it shows is what is saved now, not when the link was made.
    await saveMailbox(owner, ref.id, { ...box("info@mail.example.com"), password: "fake-newer" });
    // Two at once: only one gets it.
    const both = await Promise.allSettled([openShare(token, "", ip()), openShare(token, "", ip())]);
    expect(both.filter((r) => r.status === "fulfilled").map((r) => r.value)).toMatchObject([{ shared: { username: "info@mail.example.com", password: "fake-newer", mail: { incomingPort: 993 } } }]);
    await expect(openShare(token, "", ip())).rejects.toThrow("doesn't work any more");
    expect(await db.select().from(inboxItems).where(and(eq(inboxItems.userId, owner.id), eq(inboxItems.kind, "vault.shared")))).toHaveLength(1);
    const log = await listVaultEvents(owner, {});
    expect(JSON.stringify(log)).toContain("share_create");
    expect(JSON.stringify(log)).toContain("share_open");
    const kept = JSON.stringify([log, await db.select().from(vaultShares).where(eq(vaultShares.workspaceId, ws.workspace.id)), await db.select().from(activityLog).where(eq(activityLog.workspaceId, ws.workspace.id)), await db.select().from(inboxItems).where(eq(inboxItems.userId, owner.id))]);
    for (const secret of [token, PASSWORD, "fake-newer"]) expect(kept).not.toContain(secret);
  });

  it("stop after five wrong PINs", async () => {
    const good = await createShare(owner, ref, { hours: 1, pin: true }, yes);
    expect(good.pin).toMatch(/^\d{6}$/);
    expect(await openShare(tokenOf(good.url), "", ip())).toEqual({ pin: "missing" });
    expect(await openShare(tokenOf(good.url), "nope", ip())).toEqual({ pin: "wrong" });
    expect(await openShare(tokenOf(good.url), good.pin!, ip())).toMatchObject({ shared: { password: PASSWORD } });
    const bad = await createShare(owner, ref, { hours: 1, pin: true }, yes);
    for (let i = 0; i < 5; i++) expect(await openShare(tokenOf(bad.url), "x", ip())).toEqual({ pin: "wrong" });
    await expect(openShare(tokenOf(bad.url), bad.pin!, ip())).rejects.toThrow("doesn't work any more");
  });

  it("stop when they are too old, taken back, or the maker is gone", async () => {
    const make = async () => tokenOf((await createShare(owner, ref, { hours: 24, pin: false }, yes)).url);
    const old = await make();
    await db.update(vaultShares).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(vaultShares.itemId, ref.id));
    await expect(openShare(old, "", ip())).rejects.toThrow("doesn't work any more");
    const back = await make();
    const [open] = await openShares(owner, ref);
    await revokeShare(owner, open!.id);
    await expect(openShare(back, "", ip())).rejects.toThrow("doesn't work any more");
    expect(await openShares(owner, ref)).toEqual([]);
    const gone = await make();
    await db.update(users).set({ disabledAt: new Date() }).where(eq(users.id, owner.id));
    await expect(openShare(gone, "", ip())).rejects.toThrow("doesn't work any more");
    await expect(openShare("made-up", "", ip())).rejects.toThrow("doesn't work any more");
  });

  it("need the own password and the permission", async () => {
    await expect(createShare(owner, ref, { hours: 24, pin: false }, { confirmed: false })).rejects.toThrow();
    await expect(createShare(owner, ref, { hours: 9999, pin: false }, yes)).rejects.toThrow();
    const dev = await ws.add("developer");
    await expect(createShare({ ...dev.ctx, twoFactor: { on: true, required: true } }, ref, { hours: 24, pin: false }, yes)).rejects.toThrow();
    const other = await setupWorkspace();
    await expect(createShare({ ...other.owner.ctx, twoFactor: { on: true, required: true } }, ref, { hours: 24, pin: false }, yes)).rejects.toThrow("not found");
  });
});

describe("how full they are", () => {
  const full = () => db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), like(events.type, "vault.mailbox_full"))).orderBy(events.createdAt);
  const typed = (id: string, used: number) => saveMailbox(owner, id, { ...box("info@mail.example.com"), password: undefined, quotaUsedMb: used, quotaLimitMb: 1000 });

  it("tells once at 85% and once at 95%, and again after it was emptied", async () => {
    const [id] = await addMailboxes(owner, site.id, [box("info@mail.example.com", { quotaUsedMb: 840, quotaLimitMb: 1000 })]);
    expect(await full()).toHaveLength(0);
    await typed(id!, 860);
    await typed(id!, 870);
    // A little under the line and over it again is the same news.
    await typed(id!, 840);
    await typed(id!, 860);
    expect((await full()).map((e) => e.severity)).toEqual(["warning"]);
    await typed(id!, 960);
    expect((await full()).map((e) => [e.severity, !!e.resolvedAt])).toEqual([["warning", true], ["critical", false]]);
    await typed(id!, 100);
    expect((await full()).every((e) => e.resolvedAt)).toBe(true);
    await typed(id!, 900);
    expect(await full()).toHaveLength(3);
  });

  it("comes from cPanel, for the sites whose email is there", async () => {
    const account: AccountInput = { kind: "hosting", name: "Fake host", provider: "", loginUrl: null, ownerId: null, username: "u", cpanelUrl: "https://server.example.com:2083", cpanelUser: "fakeuser", apiToken: TOKEN };
    const accountId = await saveAccount(owner, null, account, { link: [{ siteId: site.id, role: "email_hosting" }], refuse: [] });
    const [a] = await db.select().from(vaultAccounts).where(eq(vaultAccounts.id, accountId));
    expect(a!.apiTokenEnc).toBeTruthy();
    const view = await getAccount(owner, accountId);
    expect(JSON.stringify([a, view])).not.toContain(TOKEN);
    await addMailboxes(owner, site.id, [box("info@mail.example.com"), box("none@mail.example.com")]);
    const asked: [string, string | undefined][] = [];
    const reply = (body: unknown, status = 200): Fetcher => async (url, o) => {
      asked.push([url, o?.headers?.authorization]);
      return { status, url, headers: { get: () => null }, body: typeof body === "string" ? body : JSON.stringify(body) };
    };
    const ctx = { workspaceId: ws.workspace.id, signal: new AbortController().signal } as Parameters<typeof refreshQuotas>[0];
    expect((await refreshQuotas(ctx, reply({ status: 1, errors: null, data: [{ email: "info@mail.example.com", diskused: "980.5", diskquota: "1000" }] }))).errors).toEqual([]);
    expect(asked).toEqual([["https://server.example.com:2083/execute/Email/list_pops_with_disk", `cpanel fakeuser:${TOKEN}`]]);
    const rows = () => db.select().from(siteMailboxes).where(eq(siteMailboxes.siteId, site.id)).orderBy(siteMailboxes.address);
    expect(await rows()).toMatchObject([{ quotaUsedMb: 980.5, quotaLimitMb: 1000, quotaSource: "cpanel", quotaLevel: 95 }, { quotaUsedMb: null, quotaError: "Fake host has no mailbox with this address" }]);
    expect((await full()).map((e) => e.severity)).toEqual(["critical"]);
    // A refused token keeps the last numbers and says why.
    const refused = await refreshQuotas(ctx, reply("no", 403));
    expect(refused.errors[0]!.message).toContain("refused the username or the API token");
    expect((await rows())[0]).toMatchObject({ quotaUsedMb: 980.5, quotaError: "cPanel refused the username or the API token" });
    expect(JSON.stringify([refused, await rows()])).not.toContain(TOKEN);
    // The token never goes to a server it wasn't typed for.
    await saveAccount(owner, accountId, { ...account, apiToken: undefined, cpanelUrl: "https://other.example.com:2083" });
    expect((await db.select().from(vaultAccounts).where(eq(vaultAccounts.id, accountId)))[0]!.apiTokenEnc).toBeNull();
  });

  it("understands no limit, and an answer that isn't cPanel", async () => {
    const ask = (body: string) => askCpanel({ url: "https://s.example.com:2083", user: "u", token: TOKEN }, async (url) => ({ status: 200, url, headers: { get: () => null }, body }));
    expect((await ask(JSON.stringify({ status: 1, data: [{ email: "A@b.example", diskused: 5, diskquota: "unlimited" }, { email: "c@b.example", diskused: "7", diskquota: 0 }] }))).get("a@b.example")).toEqual({ used: 5, limit: null });
    await expect(ask("<html>")).rejects.toThrow("didn't answer like cPanel");
    await expect(ask(JSON.stringify({ status: 0, errors: ["Nope"], data: null }))).rejects.toThrow("cPanel said: Nope");
  });
});
