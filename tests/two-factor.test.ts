import { eq } from "drizzle-orm";
import { generateSync } from "otplib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { loadCurrentUser } from "@/core/auth/context";
import { openSession, signInWithCode, signInWithMagicToken, signInWithPassword } from "@/core/auth/login";
import { hashPassword } from "@/core/auth/password";
import { createAuthToken } from "@/core/auth/tokens";
import { db } from "@/core/db/client";
import type { CurrentUser } from "@/core/permissions/can";
import { peopleWho } from "@/core/recipients/people";
import { parseKey } from "@/core/secrets/crypto";
import { rotateSecrets } from "@/core/secrets/rotate";
import { qrPath } from "@/core/two-factor/qr";
import { userBackupCodes, userTotp } from "@/core/two-factor/schema";
import { checkSecondStep, endOtherSessions, finishTwoFactor, renewBackupCodes, resetTwoFactorByEmail, startTwoFactor, turnOffTwoFactor } from "@/core/two-factor/service";
import { getMember, resetMemberTwoFactor, setExtraPermissions } from "@/core/users/service";
import { loginAttempts, users } from "@/core/users/schema";
import { setModuleEnabled, setTwoFactorFor, updateWorkspaceSettings } from "@/core/settings/service";
import { reload, setupWorkspace, unique } from "./helpers";

const yes = { confirmed: true }, no = { confirmed: false };
let ws: Awaited<ReturnType<typeof setupWorkspace>>;
beforeEach(async () => void (ws = await setupWorkspace()));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
const message = (p: Promise<unknown>) => p.then(() => "ok", (e: Error) => e.message);
const codeAt = (secret: string, ms = Date.now()) => generateSync({ secret, epoch: Math.floor(ms / 1000) });
/** Half a minute later: a code works once. */
const later = (seconds = 31) => vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + seconds * 1000 });

async function setUp(user: CurrentUser) {
  const { secret } = await startTwoFactor(user, no);
  const codes = await finishTwoFactor(user, codeAt(secret), no);
  return { secret, codes, user: await reload(user) };
}

it("the QR code is a drawing of the whole link", () => {
  const { size, path } = qrPath("otpauth://totp/x?secret=ABC");
  expect(size).toBeGreaterThan(20);
  expect(path).toMatch(/^M2 2h1v1h-1z/);
});

describe("setting it up", () => {
  it("needs a right code first, and then ends the other sessions", async () => {
    const { ctx } = ws.owner;
    const { secret, uri } = await startTwoFactor(ctx, no);
    expect(uri).toContain(`secret=${secret}`);
    expect(await message(finishTwoFactor(ctx, "000", no))).toContain("isn't right");
    expect((await reload(ctx)).twoFactor).toEqual({ on: false, required: false });
    const code = codeAt(secret);
    const codes = await finishTwoFactor(ctx, `${code.slice(0, 3)} ${code.slice(3)}`, no);
    expect(new Set(codes).size).toBe(10);
    expect((await reload(ctx)).twoFactor.on).toBe(true);
    expect(await loadCurrentUser(ctx.id, 1)).not.toBeNull();
    await endOtherSessions(await reload(ctx));
    expect(await loadCurrentUser(ctx.id, 1)).toBeNull();
    const kept = JSON.stringify([await db.select().from(userTotp), await db.select().from(userBackupCodes), await db.select().from(activityLog).where(eq(activityLog.workspaceId, ws.workspace.id)).orderBy(activityLog.createdAt)]);
    for (const s of [secret, ...codes]) expect(kept).not.toContain(s);
  });

  it("a new phone needs the password, and the old one works until it is ready", async () => {
    const { secret, user } = await setUp(ws.owner.ctx);
    expect(await message(startTwoFactor(user, no))).toBe("Confirm your password first.");
    const next = await startTwoFactor(user, yes);
    later();
    expect(await checkSecondStep(user.id, codeAt(secret))).toBe("app");
    await finishTwoFactor(user, codeAt(next.secret), yes);
    later(62);
    expect(await checkSecondStep(user.id, codeAt(secret))).toBeNull();
    expect(await checkSecondStep(user.id, codeAt(next.secret))).toBe("app");
  });

  it("can't be done without VAULT_KEY, and nobody has to then", async () => {
    await setTwoFactorFor(ws.owner.ctx, "everyone");
    expect((await reload(ws.owner.ctx)).twoFactor.required).toBe(true);
    vi.stubEnv("VAULT_KEY", "");
    expect(await message(startTwoFactor(ws.owner.ctx, no))).toContain("isn't set up");
    expect((await reload(ws.owner.ctx)).twoFactor.required).toBe(false);
    expect(await message(setTwoFactorFor(ws.owner.ctx, "vault"))).toContain("VAULT_KEY");
  });
});

describe("who needs it", () => {
  const ROLES = ["admin", "developer", "designer", "client"] as const;
  it("nobody, until an Owner says so", async () => {
    const owner = ws.owner.ctx;
    const people = [owner, ...(await Promise.all(ROLES.map(async (r) => (await ws.add(r)).ctx)))];
    const need = () => Promise.all(people.map(async (p) => (await reload(p)).twoFactor.required));
    expect(await need()).toEqual([false, false, false, false, false]);
    expect(await message(setTwoFactorFor(people[1]!, "everyone"))).toContain("Only an Owner");
    await setTwoFactorFor(owner, "vault");
    expect(await need()).toEqual([true, true, true, false, false]);
    // Other settings leave it as it is, and an admin can't slip it in.
    await updateWorkspaceSettings(people[1]!, { name: "Renamed", timezone: "UTC", settings: { alertEmails: [], twoFactorFor: "none" } as never });
    expect(await need()).toEqual([true, true, true, false, false]);
    await setModuleEnabled(owner, "vault", false);
    expect(await need()).toEqual([false, false, false, false, false]);
    await setTwoFactorFor(owner, "everyone");
    expect(await need()).toEqual([true, true, true, true, true]);
    await setTwoFactorFor(owner, "none");
    expect(await need()).toEqual([false, false, false, false, false]);
  });

  it("turning it off takes the password and a code, and not while it is required", async () => {
    const password = "fake-own-password";
    await db.update(users).set({ passwordHash: await hashPassword(password) }).where(eq(users.id, ws.owner.user.id));
    const { secret, codes, user } = await setUp({ ...ws.owner.ctx, ip: unique("ip") });
    const me = { ...user, ip: unique("ip") };
    later();
    expect(await message(turnOffTwoFactor(me, { password: "fake-wrong", code: codeAt(secret) }))).toContain("not your password");
    expect(await message(turnOffTwoFactor(me, { password, code: "000000" }))).toContain("isn't right");
    await setTwoFactorFor(me, "vault");
    expect(await message(turnOffTwoFactor(await reload(me), { password, code: codes[0]! }))).toContain("asks for 2FA");
    await setTwoFactorFor(me, "none");
    // Nobody loses it only because it isn't required any more.
    expect((await reload(me)).twoFactor).toEqual({ on: true, required: false });
    await turnOffTwoFactor(me, { password, code: codeAt(secret) });
    expect((await reload(me)).twoFactor.on).toBe(false);
    expect(await message(turnOffTwoFactor(await reload(me), { password, code: codes[1]! }))).toContain("off already");
  });

  it("2FA codes can be allowed for one person", async () => {
    const owner = ws.owner.ctx;
    const [admin, dev, designer] = [await ws.add("admin"), await ws.add("developer"), await ws.add("designer")];
    expect((await reload(dev.ctx)).permissions.has("vault.totp")).toBe(false);
    await setExtraPermissions(admin.ctx, designer.member.id, ["vault.totp", "core.users.manage"]);
    const given = await reload(designer.ctx);
    expect([given.permissions.has("vault.totp"), given.permissions.has("core.users.manage"), given.twoFactor.required]).toEqual([true, false, false]);
    expect((await peopleWho(db, ws.workspace.id, "vault.totp", null)).map((p) => p.id)).toContain(designer.user.id);
    expect((await getMember(owner, designer.member.id)).extras).toMatchObject([{ key: "vault.totp", fromRole: false, given: true }]);
    expect((await getMember(owner, admin.member.id)).extras).toMatchObject([{ fromRole: true }]);
    await setExtraPermissions(owner, designer.member.id, []);
    expect((await reload(designer.ctx)).permissions.has("vault.totp")).toBe(false);
    expect(await message(setExtraPermissions(dev.ctx, designer.member.id, ["vault.totp"]))).toContain("don't have permission");
    expect(await message(setExtraPermissions(admin.ctx, ws.owner.member.id, []))).toContain("Only an Owner");
  });
});

describe("signing in", () => {
  const PASS = "fake-own-password";
  const first = async (id: string) => createAuthToken(db, id, "code");
  beforeEach(async () => void (await db.update(users).set({ passwordHash: await hashPassword(PASS) }).where(eq(users.id, ws.owner.user.id))));

  it("the password or a link alone signs nobody in", async () => {
    const { user, email } = { user: ws.owner.ctx, email: ws.owner.user.email };
    expect(await signInWithPassword(email, PASS, unique("ip"))).toMatchObject({ needsCode: false });
    const { secret } = await setUp(user);
    const logins = async () => (await db.select().from(activityLog).where(eq(activityLog.actorLabel, email)).orderBy(activityLog.createdAt)).filter((l) => l.action === "auth.login").map((l) => l.data!.method);
    expect(await signInWithPassword(email, PASS, unique("ip"))).toMatchObject({ needsCode: true });
    expect(await signInWithMagicToken(await createAuthToken(db, user.id, "magic"), unique("ip"))).toMatchObject({ needsCode: true });
    expect(await logins()).toEqual(["password"]);
    // The token of the first step opens no session.
    const token = await first(user.id);
    expect(await openSession(token)).toBeNull();
    expect(await signInWithCode(token, "123", unique("ip"))).toBeNull();
    later();
    expect(await signInWithCode(token, codeAt(secret), unique("ip"))).toMatchObject({ id: user.id });
    expect(await logins()).toEqual(["password", "app"]);
    expect(await signInWithCode(token, codeAt(secret), unique("ip"))).toBe("expired");
  });

  it("a code works once, one step early or late, and not from last minute", async () => {
    const { secret, user } = await setUp(ws.owner.ctx);
    expect(await checkSecondStep(user.id, codeAt(secret))).toBeNull(); // Used while setting it up.
    later(300);
    const now = Date.now();
    expect(await checkSecondStep(user.id, codeAt(secret, now - 90_000))).toBeNull();
    const tries = await Promise.all([1, 2, 3].map(() => checkSecondStep(user.id, codeAt(secret, now))));
    expect(tries.filter(Boolean)).toEqual(["app"]);
    expect(await checkSecondStep(user.id, codeAt(secret, now + 30_000))).toBe("app");
  });

  it("a backup code works once, also typed carelessly and with another key", async () => {
    const { codes, user } = await setUp(ws.owner.ctx);
    vi.stubEnv("VAULT_KEY", Buffer.alloc(32, 9).toString("base64"));
    expect(await checkSecondStep(user.id, ` ${codes[0]!.toUpperCase().replaceAll("-", " ")} `)).toBe("backup");
    expect(await checkSecondStep(user.id, codes[0]!)).toBeNull();
    const fresh = await renewBackupCodes(user, yes);
    expect(await checkSecondStep(user.id, codes[1]!)).toBeNull();
    expect(await checkSecondStep(user.id, fresh[1]!)).toBe("backup");
  });

  it("only a few guesses", async () => {
    const { secret, user } = await setUp(ws.owner.ctx);
    const token = await first(user.id);
    for (let i = 0; i < 5; i++) expect(await signInWithCode(token, "000000", unique("ip"))).toBeNull();
    later();
    expect(await signInWithCode(token, codeAt(secret), unique("ip"))).toBe("limited");
    await db.delete(loginAttempts).where(eq(loginAttempts.key, `code:email:${user.email}`));
  });

  it("the token for a session works once", async () => {
    const token = await createAuthToken(db, ws.owner.user.id, "session");
    const opened = await Promise.all([openSession(token), openSession(token)]);
    expect(opened.filter(Boolean)).toHaveLength(1);
  });
});

describe("losing the phone", () => {
  it("an admin resets it for others, but not for an Owner", async () => {
    const [admin, dev] = [await ws.add("admin"), await ws.add("developer")];
    await setUp(dev.ctx);
    await setUp(ws.owner.ctx);
    expect(await message(resetMemberTwoFactor(admin.ctx, dev.member.id, no))).toBe("Confirm your password first.");
    expect(await message(resetMemberTwoFactor(admin.ctx, ws.owner.member.id, yes))).toContain("Only an Owner");
    await resetMemberTwoFactor(admin.ctx, dev.member.id, yes);
    expect((await reload(dev.ctx)).twoFactor).toEqual({ on: false, required: false });
    await resetTwoFactorByEmail(ws.owner.user.email);
    expect((await reload(ws.owner.ctx)).twoFactor.on).toBe(false);
    expect(await message(resetTwoFactorByEmail("nobody@example.com"))).toContain("Nobody");
  });

  it("vault:rotate keeps it working", async () => {
    const { secret, user } = await setUp(ws.owner.ctx);
    const key = parseKey(process.env.VAULT_KEY), next = Buffer.alloc(32, 9);
    await rotateSecrets(key, next);
    vi.stubEnv("VAULT_KEY", next.toString("base64"));
    later();
    expect(await checkSecondStep(user.id, codeAt(secret))).toBe("app");
    await rotateSecrets(next, key);
  });
});
