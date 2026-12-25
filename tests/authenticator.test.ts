import { and, eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { sameName } from "@/core/providers/same";
import { listVaultEvents } from "@/modules/vault/audit";
import { REVEALS_PER_HOUR } from "@/modules/vault/constants";
import { setItemAccess } from "@/modules/vault/items";
import { base32, matchEntry, readTotp } from "@/modules/vault/otpauth";
import { vaultTotp } from "@/modules/vault/schema";
import { listAccounts, saveAccount, type AccountInput } from "@/modules/vault/service";
import { codeAt, getTotp, importTotp, openBackupCodes, openCode, removeTotp, saveTotp, saveTotpSettings } from "@/modules/vault/totp";
import { setupWorkspace } from "./helpers";

/** The keys of RFC 6238, which are public: "12345678901234567890…" */
const rfc = (bytes: number) => base32(new TextEncoder().encode("1234567890".repeat(7).slice(0, bytes)));
const SECRET = rfc(20);

describe("codes", () => {
  it("are those of RFC 6238", () => {
    const table: [number, string, string, string][] = [
      [59, "94287082", "46119246", "90693936"],
      [1111111109, "07081804", "68084774", "25091201"],
      [1111111111, "14050471", "67062674", "99943326"],
      [1234567890, "89005924", "91819424", "93441116"],
      [2000000000, "69279037", "90698825", "38618901"],
      [20000000000, "65353130", "77737706", "47863826"],
    ];
    for (const [at, sha1, sha256, sha512] of table) {
      const code = (algorithm: "sha1" | "sha256" | "sha512", bytes: number) => codeAt({ secret: rfc(bytes), algorithm, digits: 8, period: 30 }, at * 1000);
      expect([code("sha1", 20), code("sha256", 32), code("sha512", 64)]).toEqual([sha1, sha256, sha512]);
    }
  });
  it("change at the end of the period and not before", () => {
    const at = (s: number) => codeAt({ secret: SECRET, algorithm: "sha1", digits: 6, period: 30 }, s * 1000);
    expect(at(30)).toBe(at(59.9));
    expect(at(59.9)).toBe("287082");
    expect(at(60)).not.toBe(at(59));
    expect(at(29)).not.toBe(at(30));
  });
  it("work with the short keys many companies still give", () => {
    expect(codeAt({ secret: rfc(10), algorithm: "sha1", digits: 6, period: 30 }, 0)).toMatch(/^\d{6}$/);
  });
});

/* A small writer for the export of Google Authenticator. */
const varint = (n: number): number[] => (n < 128 ? [n] : [(n & 127) | 128, ...varint(Math.floor(n / 128))]);
const num = (field: number, n: number) => [field << 3, ...varint(n)];
const bytes = (field: number, b: Iterable<number>) => [(field << 3) | 2, ...varint([...b].length), ...b];
const text = (s: string) => new TextEncoder().encode(s);
const account = (key: string, name: string, issuer: string, o: { algorithm?: number; digits?: number; type?: number } = {}) =>
  bytes(1, [...bytes(1, text(key)), ...bytes(2, text(name)), ...bytes(3, text(issuer)), ...num(4, o.algorithm ?? 1), ...num(5, o.digits ?? 1), ...num(6, o.type ?? 2)]);
const exported = (...parts: number[][]) => `otpauth-migration://offline?data=${encodeURIComponent(Buffer.from([...parts.flat(), ...num(2, 1)]).toString("base64"))}`;

describe("reading", () => {
  it("understands otpauth links", () => {
    expect(readTotp(`otpauth://totp/GitHub:omar%40example.com?secret=${SECRET.toLowerCase()}&issuer=GitHub`)).toEqual({ entries: [{ issuer: "GitHub", label: "omar@example.com", secret: SECRET, algorithm: "sha1", digits: 6, period: 30 }], skipped: [] });
    expect(readTotp(`otpauth://totp/omar?secret=${SECRET}&algorithm=SHA256&digits=8&period=60`).entries[0]).toMatchObject({ issuer: "", label: "omar", algorithm: "sha256", digits: 8, period: 60 });
    expect(readTotp(`otpauth://hotp/Bank:omar?secret=${SECRET}&counter=1`)).toEqual({ entries: [], skipped: ["Bank"] });
    for (const bad of ["otpauth://totp/x", "otpauth://totp/x?secret=1", `otpauth://totp/x?secret=${SECRET}&period=0`, `otpauth://totp/x?secret=${SECRET}&algorithm=MD5`]) expect(() => readTotp(bad)).toThrow();
  });
  it("understands a typed key, and nothing else", () => {
    expect(readTotp(" jbsw y3dp-ehpk 3pxp ").entries[0]).toMatchObject({ secret: "JBSWY3DPEHPK3PXP", digits: 6 });
    expect(() => readTotp("https://example.com")).toThrow("something else");
    expect(() => readTotp("hello 1")).toThrow("setup key");
  });
  it("understands a Google Authenticator export", () => {
    const uri = exported(
      account("12345678901234567890", "GitHub:omar@example.com", "GitHub"),
      account("fake-key-number-two", "ops@example.com", "Hetzner", { algorithm: 2, digits: 2 }),
      account("fake-key-number-three", "omar", "Counter Bank", { type: 1 }),
      account("fake-key-number-four", "Şirket:ali", "", { algorithm: 0, digits: 0, type: 0 }),
    );
    expect(readTotp(uri)).toEqual({
      entries: [
        { issuer: "GitHub", label: "omar@example.com", secret: SECRET, algorithm: "sha1", digits: 6, period: 30 },
        { issuer: "Hetzner", label: "ops@example.com", secret: base32(text("fake-key-number-two")), algorithm: "sha256", digits: 8, period: 30 },
        { issuer: "Şirket", label: "ali", secret: base32(text("fake-key-number-four")), algorithm: "sha1", digits: 6, period: 30 },
      ],
      skipped: ["Counter Bank"],
    });
    expect(readTotp(exported(account("12345678901234567890", "a", "A"), num(3, 3), num(4, 1), num(5, 77))).part).toEqual({ index: 2, of: 3, batch: 77 });
    for (const bad of ["otpauth-migration://offline", "otpauth-migration://offline?data=%%%", "otpauth-migration://offline?data=CgU", "otpauth-migration://offline?data="]) expect(() => readTotp(bad)).toThrow("can't be read");
  });
  it("finds the account it belongs to, or says that it isn't clear", () => {
    const a = (id: string, provider: string, username: string, name = id) => ({ id, name, provider, username });
    const one = [a("1", "GitHub", "omar@example.com"), a("2", "Hetzner", "ops"), a("3", "Hetzner", "other"), a("4", "Figma", "")];
    const match = (issuer: string, label: string) => matchEntry({ issuer, label }, one, sameName)?.id ?? null;
    expect([match("github", "OMAR@example.com"), match("Hetzner", "other"), match("Hetzner", "third"), match("GitHub", "someone@else.example"), match("Figma", "x"), match("GitHub", ""), match("", "ops")]).toEqual(["1", "3", null, null, "4", "1", null]);
  });
});

describe("2FA of an account", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser;
  let id: string;
  const on = (u: CurrentUser): CurrentUser => ({ ...u, twoFactor: { on: true, required: true } });
  const input = (name: string, extra: Partial<AccountInput> = {}): AccountInput => ({ kind: "other", name, loginUrl: null, ownerId: null, ...extra });
  const yes = { confirmed: true };
  const entry = { issuer: "GitHub", label: "omar", secret: SECRET };
  beforeEach(async () => {
    ws = await setupWorkspace();
    owner = on(ws.owner.ctx);
    id = await saveAccount(owner, null, input("GitHub"));
  });

  it("is encrypted, and its key never comes back", async () => {
    await saveTotp(owner, id, entry);
    await saveTotpSettings(owner, id, { notifyOwnerOnView: true, backupCodes: "fake-backup-1\nfake-backup-2" });
    const now = Date.now();
    const { code, leftMs, period } = await openCode(owner, id, { ...yes, now });
    expect(code).toBe(codeAt({ secret: SECRET, algorithm: "sha1", digits: 6, period: 30 }, now));
    expect(period).toBe(30);
    expect(leftMs).toBe(30_000 - (now % 30_000));
    expect(await openBackupCodes(owner, id, yes)).toBe("fake-backup-1\nfake-backup-2");
    const mine = (t: { workspaceId: unknown }) => eq(t.workspaceId as never, ws.workspace.id);
    const kept = JSON.stringify([await db.select().from(vaultTotp).where(mine(vaultTotp)), await getTotp(owner, id), await listAccounts(owner), await listVaultEvents(owner, {}), await db.select().from(activityLog).where(mine(activityLog)), await db.select().from(events).where(mine(events)), await db.select().from(notifications).where(mine(notifications)), await db.select().from(inboxItems).where(mine(inboxItems))]);
    for (const secret of [SECRET, code, "fake-backup"]) expect(kept).not.toContain(secret);
    expect((await listAccounts(owner))[0]).toMatchObject({ hasTotp: true, canSeeCodes: true });
    await expect(saveTotp(owner, id, entry)).rejects.toThrow("already");
    await saveTotp(owner, id, { ...entry, secret: rfc(10) }, { replace: true });
    expect(await getTotp(owner, id)).toMatchObject({ hasBackupCodes: true, notifyOwnerOnView: true });
    await removeTotp(owner, id);
    expect((await listAccounts(owner))[0]).toMatchObject({ hasTotp: false });
    await expect(openCode(owner, id, yes)).rejects.toThrow("no 2FA");
  });

  it("shows codes only with the permission, the account, own 2FA and the own password", async () => {
    await saveTotp(owner, id, entry);
    const dev = await ws.add("developer");
    const admin = await ws.add("admin");
    await setItemAccess(owner, { type: "account", id }, { userIds: [dev.user.id], teamIds: [] });
    // A developer may see the password but not the code, unless someone said so.
    await expect(openCode(on(dev.ctx), id, yes)).rejects.toThrow();
    // An admin has the permission, but wasn't given this account.
    await expect(openCode(on(admin.ctx), id, yes)).rejects.toThrow("weren't given");
    await setItemAccess(owner, { type: "account", id }, { userIds: [admin.user.id], teamIds: [] });
    await expect(openCode({ ...admin.ctx, twoFactor: { on: false, required: true } }, id, yes)).rejects.toThrow("Set up 2FA");
    await expect(openCode(on(admin.ctx), id, { confirmed: false })).rejects.toMatchObject({ name: "ConfirmError" });
    expect((await openCode(on(admin.ctx), id, yes)).code).toMatch(/^\d{6}$/);
    await expect(openBackupCodes(on(admin.ctx), id, yes)).rejects.toThrow("No backup codes");
    await expect(saveTotp(on(dev.ctx), id, entry, { replace: true })).rejects.toThrow();
    const other = await setupWorkspace();
    await expect(openCode(on(other.owner.ctx), id, yes)).rejects.toThrow("not found");
  });

  it("writes down one look once, tells the other Owners, and counts toward the limit", async () => {
    await saveTotp(owner, id, entry);
    await saveTotpSettings(owner, id, { notifyOwnerOnView: true });
    const admin = await ws.add("admin");
    const who = on(admin.ctx);
    await setItemAccess(owner, { type: "account", id }, { userIds: [admin.user.id], teamIds: [] });
    const looks = async () => (await listVaultEvents(owner, { itemId: id })).filter((e) => e.action === "totp").length;
    const now = Date.now();
    await openCode(who, id, { ...yes, now });
    // The next codes of the same look, also when the password was typed too long ago by then.
    await openCode(who, id, { confirmed: false, now: now + 60_000 });
    expect(await looks()).toBe(1);
    await openCode(who, id, { ...yes, now: now + 200_000 });
    expect(await looks()).toBe(2);
    const news = await db.select().from(inboxItems).where(and(eq(inboxItems.userId, owner.id), eq(inboxItems.kind, "vault.totp_viewed")));
    expect(news).toHaveLength(2);
    expect(news[0]!.title).toBe("2FA code viewed: GitHub");
    // Nobody hears about themselves.
    await openCode(owner, id, yes);
    expect(await db.$count(inboxItems, and(eq(inboxItems.userId, owner.id), eq(inboxItems.kind, "vault.totp_viewed")))).toBe(2);
    for (let i = 3; i <= REVEALS_PER_HOUR; i++) await openCode(who, id, { ...yes, now: now + i * 200_000 });
    await expect(openCode(who, id, { ...yes, now: now + 10_000_000 })).rejects.toThrow("in the last hour");
  });

  it("comes from a phone for several accounts, all or none", async () => {
    const list = [{ entry, accountId: id }, { entry: { issuer: "Hetzner", label: "ops@example.com", secret: rfc(32) }, accountId: null }];
    await expect(importTotp(owner, [...list, { entry, accountId: id }])).rejects.toThrow("same account");
    await expect(importTotp(owner, [list[1]!, { entry: { ...entry, secret: "no" }, accountId: id }])).rejects.toThrow();
    expect(await listAccounts(owner)).toHaveLength(1);
    expect(await importTotp(owner, list)).toBe(2);
    expect((await listAccounts(owner)).map((a) => [a.name, a.username, a.hasTotp])).toEqual([["GitHub", "", true], ["Hetzner", "ops@example.com", true]]);
    // One of them has it now, so nothing of the next try stays.
    await expect(importTotp(owner, [{ entry: { ...entry, issuer: "New" }, accountId: null }, { entry, accountId: id }])).rejects.toThrow("already");
    expect(await listAccounts(owner)).toHaveLength(2);
  });
});
