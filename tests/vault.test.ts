import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { confirmPassword, isConfirmed } from "@/core/auth/confirm";
import { hashPassword } from "@/core/auth/password";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { inboxItems } from "@/core/inbox/schema";
import type { SystemRoleKey } from "@/core/modules/types";
import type { CurrentUser } from "@/core/permissions/can";
import { rolePermissions, roles } from "@/core/permissions/schema";
import { decrypt, encrypt, keyId, parseKey, vaultProblem } from "@/core/secrets/crypto";
import { rotateSecrets } from "@/core/secrets/rotate";
import { siteAccess } from "@/core/sites/schema";
import { listTeams, saveTeam } from "@/core/teams/service";
import { users } from "@/core/users/schema";
import { listVaultEvents } from "@/modules/vault/audit";
import { vaultAccounts, vaultEvents } from "@/modules/vault/schema";
import { logItemCopy, openItem, setItemAccess } from "@/modules/vault/items";
import { linkSite, listAccounts, saveAccount, setAccountArchived, type AccountInput } from "@/modules/vault/service";
import { openBackupCodes, openCode, saveTotp, saveTotpSettings } from "@/modules/vault/totp";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const KEY = parseKey(process.env.VAULT_KEY);
const OTHER = Buffer.alloc(32, 9);
const PASSWORD = "fake-password-123";
const NOTES = "fake recovery notes";
const at = { table: "vault_accounts", column: "secret_enc", id: "1" };
const yes = { confirmed: true };
const reveal = (user: CurrentUser, id: string, field: "secret" | "notes", c: { confirmed: boolean }) => openItem(user, { type: "account", id }, field, c);
const logCopy = (user: CurrentUser, id: string) => logItemCopy(user, { type: "account", id });
const setAccountAccess = (user: CurrentUser, id: string, to: { userIds: string[]; teamIds: string[] }) => setItemAccess(user, { type: "account", id }, to);

const account = (extra: Partial<AccountInput> = {}): AccountInput => ({ kind: "hosting", name: "Hetzner main", provider: "Hetzner", loginUrl: "https://accounts.example.com", username: "ops@example.com", password: PASSWORD, notes: NOTES, ownerId: null, ...extra });

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
/** People here have 2FA on, except where a test says otherwise. */
const withCode = <T extends CurrentUser>(u: T): T => ({ ...u, twoFactor: { on: true, required: true } });
beforeEach(async () => {
  ws = await setupWorkspace();
  ws.owner.ctx = withCode(ws.owner.ctx);
});
afterEach(() => {
  process.env.VAULT_KEY = KEY.toString("base64");
  vi.restoreAllMocks();
});
const person = async (role: SystemRoleKey) => withCode((await ws.add(role)).ctx);
const code = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);

describe("encryption", () => {
  it("opens what it closed, differently every time", () => {
    const text = "كلمة سر وهمية 🔑 \n x";
    const [a, b] = [encrypt(text, at), encrypt(text, at)];
    expect(a).not.toBe(b);
    expect(a).not.toContain(text);
    expect([decrypt(a, at), decrypt(b, at)]).toEqual([text, text]);
    expect(decrypt(encrypt("", at), at)).toBe("");
  });

  it("refuses another key, another place, and anything that was changed", () => {
    const sealed = encrypt(PASSWORD, at);
    expect(() => decrypt(sealed, at, OTHER)).toThrow("another VAULT_KEY");
    for (const other of [{ id: "2" }, { column: "notes_enc" }, { table: "x" }]) expect(() => decrypt(sealed, { ...at, ...other })).toThrow("changed outside");
    const parts = sealed.split(".");
    for (const i of [2, 3, 4]) {
      const bytes = Buffer.from(parts[i]!, "base64");
      bytes[0]! ^= 1;
      expect(() => decrypt(parts.with(i, bytes.toString("base64")).join("."), at)).toThrow("changed outside");
    }
    // A shorter tag would be easier to guess.
    expect(() => decrypt(parts.with(3, Buffer.from(parts[3]!, "base64").subarray(0, 4).toString("base64")).join("."), at)).toThrow("changed outside");
    expect(() => decrypt("nonsense", at)).toThrow("can't read");
  });

  it("says when the key is missing or wrong, without repeating it", () => {
    expect(vaultProblem()).toBeNull();
    process.env.VAULT_KEY = "";
    expect(vaultProblem()).toContain("isn't set up");
    process.env.VAULT_KEY = "too-short-value";
    expect(vaultProblem()).toContain("32 bytes");
    expect(vaultProblem()).not.toContain("too-short-value");
    expect(keyId(KEY)).toMatch(/^[0-9a-f]{8}$/);
  });
});

describe("accounts", () => {
  it("never store, list or log what is secret", async () => {
    const { ctx: owner } = ws.owner;
    const spy = [vi.spyOn(console, "log"), vi.spyOn(console, "error")];
    const id = await saveAccount(owner, null, account());
    await saveAccount(owner, id, account({ password: "fake-second-456", notes: undefined, username: "new@example.com" }));
    const [row] = await db.select().from(vaultAccounts).where(eq(vaultAccounts.id, id));
    const list = await listAccounts(owner);
    expect(list).toMatchObject([{ id, hasPassword: true, hasNotes: true, canReveal: true, username: "new@example.com" }]);
    const log = await db.select().from(activityLog).where(eq(activityLog.workspaceId, ws.workspace.id));
    const seen = await db.select().from(vaultEvents).where(eq(vaultEvents.workspaceId, ws.workspace.id));
    expect(log.find((l) => l.action === "vault.update")!.data).toEqual({ username: { from: "ops@example.com", to: "new@example.com" }, password: "changed" });
    const everything = JSON.stringify([row, list, log, seen, spy.map((s) => s.mock.calls)]);
    for (const secret of [PASSWORD, "fake-second-456", NOTES]) expect(everything).not.toContain(secret);
    expect(everything.match(/v1\./g)).toHaveLength(2);
    expect([await reveal(owner, id, "secret", yes), await reveal(owner, id, "notes", yes)]).toEqual(["fake-second-456", NOTES]);
    // Empty removes it, leaving it out doesn't.
    await saveAccount(owner, id, account({ password: "", notes: undefined }));
    expect((await listAccounts(owner))[0]).toMatchObject({ hasPassword: false, hasNotes: true, passwordChangedAt: null });
    expect(await code(reveal(owner, id, "secret", yes))).toBe("No password is saved.");
  });

  it("can't be saved without the key", async () => {
    process.env.VAULT_KEY = "";
    expect(await code(saveAccount(ws.owner.ctx, null, account({ password: undefined })))).toContain("isn't set up");
    expect(await listAccounts(ws.owner.ctx)).toEqual([]);
  });

  it("open for people and teams who were given them, and only after their own password", async () => {
    const { ctx: owner } = ws.owner;
    const [admin, dev, designer] = [await person("admin"), await person("developer"), await person("designer")];
    const id = await saveAccount(owner, null, account());
    // An Admin manages the accounts, but opens only what they were given.
    expect(await code(reveal(admin, id, "secret", yes))).toContain("weren't given");
    await setAccountAccess(owner, id, { userIds: [admin.id], teamIds: [] });
    expect(await reveal(admin, id, "secret", yes)).toBe(PASSWORD);
    expect(await code(reveal(admin, id, "secret", { confirmed: false }))).toBe("Confirm your password first.");

    await saveTeam(owner, null, { name: "Dev", icon: "users", color: "renewals", members: [dev.id, designer.id], siteScope: "all", telegramChatId: "" });
    await setAccountAccess(owner, id, { userIds: [], teamIds: [(await listTeams(owner))[0]!.id] });
    expect(await reveal(dev, id, "secret", yes)).toBe(PASSWORD);
    // In the team, but without the permission.
    expect(await code(reveal(designer, id, "secret", yes))).toContain("don't have permission");
    expect(await code(reveal(admin, id, "secret", yes))).toContain("weren't given");
    expect(await code(logCopy(admin, id))).not.toBe("ok");

    // Without 2FA nothing opens, whatever else is right.
    expect(await code(reveal({ ...owner, twoFactor: { on: false, required: true } }, id, "secret", yes))).toContain("Set up 2FA");

    // Someone of another workspace.
    const stranger = withCode((await setupWorkspace()).owner.ctx);
    expect(await code(reveal(stranger, id, "secret", yes))).toBe("Account not found.");
    for (const p of [saveAccount(dev, id, account()), setAccountAccess(dev, id, { userIds: [dev.id], teamIds: [] }), listVaultEvents(dev, {})]) expect(await code(p)).toContain("don't have permission");
  });

  it("show a limited role the accounts of its sites, without naming the others", async () => {
    const { ctx: owner } = ws.owner;
    const [mine, hidden] = [await addSite(owner, `${unique("m")}.com`), await addSite(owner, `${unique("h")}.com`)];
    const designer = await person("designer");
    await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: mine.id, userId: designer.id });
    const [shared, other] = [await saveAccount(owner, null, account()), await saveAccount(owner, null, account({ name: "Natro" }))];
    await linkSite(owner, shared, mine.id, "hosting");
    await linkSite(owner, shared, hidden.id, "hosting");
    await linkSite(owner, other, hidden.id, "registrar");
    await db.update(roles).set({ siteScope: "assigned" }).where(eq(roles.id, designer.role.id));
    const limited = await reload(designer);
    expect(limited.siteScope).toBe("assigned");
    expect((await listAccounts(limited)).map((a) => [a.name, a.sites.map((s) => s.domain), a.canReveal])).toEqual([["Hetzner main", [mine.domain], false]]);
    // A second account for the same role takes the place of the first.
    await linkSite(owner, other, mine.id, "hosting");
    expect((await listAccounts(limited)).map((a) => a.name)).toEqual(["Natro"]);
    expect((await listAccounts(owner, { siteId: hidden.id })).map((a) => a.name)).toEqual(["Hetzner main", "Natro"]);
  });

  it("stay in the history when they are archived", async () => {
    const { ctx: owner } = ws.owner;
    const id = await saveAccount(owner, null, account());
    await reveal(owner, id, "secret", yes);
    await logCopy(owner, id);
    await setAccountArchived(owner, id, true);
    expect(await listAccounts(owner)).toEqual([]);
    expect(await listAccounts(owner, { archived: true })).toHaveLength(1);
    expect((await listVaultEvents(owner, { itemId: id })).map((e) => e.action).sort()).toEqual(["archive", "copy", "create", "reveal"]);
    expect(await listVaultEvents(owner, { userId: owner.id })).toHaveLength(4);
  });
});

describe("the limit", () => {
  it("stops at 30 in an hour, also at the same time, and tells the Owners once", async () => {
    const { ctx: owner } = ws.owner;
    const dev = await person("developer");
    const id = await saveAccount(owner, null, account());
    await setAccountAccess(owner, id, { userIds: [dev.id], teamIds: [] });
    const all: string[] = [];
    for (let i = 0; i < 4; i++) all.push(...(await Promise.all(Array.from({ length: 8 }, () => code(reveal(dev, id, "secret", yes))))));
    expect(all.filter((r) => r === "ok")).toHaveLength(30);
    expect(all.filter((r) => r.startsWith("You opened 30 passwords"))).toHaveLength(2);
    expect(await db.$count(vaultEvents, and(eq(vaultEvents.userId, dev.id), eq(vaultEvents.action, "reveal")))).toBe(30);
    const told = await db.select().from(inboxItems).where(eq(inboxItems.workspaceId, ws.workspace.id));
    expect(told).toMatchObject([{ userId: owner.id, category: "vault", severity: "critical" }]);
    const [event] = await db.select().from(events).where(eq(events.type, "vault.limit"));
    expect(JSON.stringify([event, told])).not.toContain(PASSWORD);
    expect(await db.select().from(notifications).where(eq(notifications.eventId, event!.id))).toMatchObject([{ channel: "email", recipient: owner.email }]);
    // Others go on.
    expect(await reveal(owner, id, "secret", yes)).toBe(PASSWORD);
  });
});

describe("a new key", () => {
  it("closes everything again, and running it twice changes nothing", async () => {
    const { ctx: owner } = ws.owner;
    const id = await saveAccount(owner, null, account());
    const mine = () => db.select({ s: vaultAccounts.secretEnc, n: vaultAccounts.notesEnc }).from(vaultAccounts).where(eq(vaultAccounts.id, id));
    await saveTotp(owner, id, { secret: "JBSWY3DPEHPK3PXP" });
    await saveTotpSettings(owner, id, { notifyOwnerOnView: false, backupCodes: "fake-backup" });
    const at = Date.now();
    const { code: before } = await openCode(withCode(owner), id, { confirmed: true, now: at });
    // Accounts of the tests before are in the same database.
    const first = await rotateSecrets(KEY, OTHER);
    expect(first.map((r) => r.place)).toEqual(expect.arrayContaining(["vault_accounts.notes_enc", "vault_accounts.secret_enc", "vault_totp.backup_codes_enc", "vault_totp.secret_enc"]));
    expect(await code(reveal(owner, id, "secret", yes))).toContain("another VAULT_KEY");
    process.env.VAULT_KEY = OTHER.toString("base64");
    expect([await reveal(owner, id, "secret", yes), await reveal(owner, id, "notes", yes)]).toEqual([PASSWORD, NOTES]);
    expect((await openCode(withCode(owner), id, { confirmed: true, now: at })).code).toBe(before);
    expect(await openBackupCodes(withCode(owner), id, { confirmed: true })).toBe("fake-backup");
    const after = await mine();
    expect((await rotateSecrets(KEY, OTHER)).every((r) => r.changed === 0)).toBe(true);
    expect(await mine()).toEqual(after);
    // The wrong old key changes nothing at all.
    await expect(rotateSecrets(Buffer.alloc(32, 1), KEY)).rejects.toThrow("another VAULT_KEY");
    expect(await mine()).toEqual(after);
    await rotateSecrets(OTHER, KEY);
  });
});

describe("typing your own password again", () => {
  it("counts for ten minutes, for this person and this password only", async () => {
    const { ctx: owner } = ws.owner;
    await db.update(users).set({ passwordHash: await hashPassword("fake-own-password") }).where(eq(users.id, owner.id));
    await expect(confirmPassword(owner, "wrong")).rejects.toThrow("not your password");
    const now = new Date();
    const token = await confirmPassword(owner, "fake-own-password", now);
    const after = (minutes: number) => new Date(now.getTime() + minutes * 60_000);
    expect(await isConfirmed(owner, token, after(9))).toBe(true);
    expect(await isConfirmed(owner, token, after(11))).toBe(false);
    expect(await isConfirmed(await person("admin"), token, now)).toBe(false);
    const parts = token.split(".");
    expect(await isConfirmed(owner, parts.with(2, String(after(60).getTime())).join("."), after(61))).toBe(false);
    for (const bad of [undefined, "", "a.b.c.d"]) expect(await isConfirmed(owner, bad)).toBe(false);
    await db.update(users).set({ sessionVersion: 2 }).where(eq(users.id, owner.id));
    expect(await isConfirmed(owner, token, now)).toBe(false);
  });
});

it("new workspaces give the permissions to the right roles", async () => {
  const of = async (key: SystemRoleKey) => (await db.select({ p: rolePermissions.permission }).from(rolePermissions).where(eq(rolePermissions.roleId, (await ws.role(key)).id))).map((r) => r.p).filter((p) => p.startsWith("vault.")).sort();
  expect(await of("admin")).toEqual(["vault.manage", "vault.read", "vault.reveal", "vault.share", "vault.totp"]);
  expect(await of("developer")).toEqual(["vault.read", "vault.reveal"]);
  expect(await of("designer")).toEqual(["vault.read"]);
  expect(await of("client")).toEqual([]);
});
