import { randomInt, randomUUID } from "node:crypto";
import { and, count, eq, isNotNull, isNull, lt } from "drizzle-orm";
import { generateSecret, generateURI, verifySync } from "otplib";
import { logActivity, logUserAction } from "@/core/activity/service";
import { confirmPassword } from "@/core/auth/confirm";
import { allowAttempt } from "@/core/auth/rate-limit";
import { hashToken } from "@/core/auth/tokens";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ConfirmError, UserError } from "@/core/errors";
import type { CurrentUser } from "@/core/permissions/can";
import { decrypt, encrypt } from "@/core/secrets/crypto";
import { users } from "@/core/users/schema";
import { userBackupCodes, userTotp } from "./schema";

const BACKUP_CODES = 10;
/** Without letters that look like others. */
const LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
const place = (id: string, column: "secret_enc" | "pending_enc") => ({ table: "user_totp", column, id });

export const twoFactorOn = async (ex: Executor, userId: string) =>
  Boolean((await ex.select({ id: userTotp.id }).from(userTotp).where(and(eq(userTotp.userId, userId), isNotNull(userTotp.enabledAt))))[0]);

export async function twoFactorStatus(user: CurrentUser) {
  const [[row], [left]] = await Promise.all([
    db.select({ at: userTotp.enabledAt }).from(userTotp).where(eq(userTotp.userId, user.id)),
    db.select({ n: count() }).from(userBackupCodes).where(and(eq(userBackupCodes.userId, user.id), isNull(userBackupCodes.usedAt))),
  ]);
  return { onSince: row?.at ?? null, codesLeft: left!.n, required: user.twoFactor.required };
}

/** Someone who has 2FA already types their password before it changes. */
const mustConfirm = (user: CurrentUser, confirmed: boolean) => {
  if (user.twoFactor.on && !confirmed) throw new ConfirmError();
};

/** A new secret for an authenticator app. It counts from the first right code. */
export async function startTwoFactor(user: CurrentUser, { confirmed }: { confirmed: boolean }) {
  mustConfirm(user, confirmed);
  const secret = generateSecret();
  await db.transaction(async (tx) => {
    const [row] = await tx.insert(userTotp).values({ id: randomUUID(), userId: user.id }).onConflictDoUpdate({ target: userTotp.userId, set: { updatedAt: new Date() } }).returning({ id: userTotp.id });
    await tx.update(userTotp).set({ pendingEnc: encrypt(secret, place(row!.id, "pending_enc")) }).where(eq(userTotp.id, row!.id));
  });
  return { secret, uri: generateURI({ issuer: user.workspace.name, label: user.email, secret }) };
}

const digits = (code: string) => code.replace(/\s/g, "");

/** The step of a right code, or null. One step early or late is fine: clocks differ. */
function stepOf(secret: string, code: string, after = 0) {
  if (!/^\d{6}$/.test(code)) return null;
  const r = verifySync({ secret, token: code, epochTolerance: 30, ...(after && { afterTimeStep: after }) });
  return r.valid && "timeStep" in r ? r.timeStep : null;
}

function newBackupCodes() {
  const part = () => Array.from({ length: 4 }, () => LETTERS[randomInt(LETTERS.length)]).join("");
  return Array.from({ length: BACKUP_CODES }, () => [part(), part(), part()].join("-"));
}
async function replaceBackupCodes(tx: Tx, userId: string) {
  const codes = newBackupCodes();
  await tx.delete(userBackupCodes).where(eq(userBackupCodes.userId, userId));
  await tx.insert(userBackupCodes).values(codes.map((c) => ({ userId, codeHash: hashToken(c) })));
  return codes;
}

/**
 * Turns it on, and returns the backup codes: the only time they can be seen.
 * Nothing else changes yet: a new session would load the page again, and the codes would be gone. See `endOtherSessions`.
 */
export async function finishTwoFactor(user: CurrentUser, code: string, { confirmed }: { confirmed: boolean }) {
  mustConfirm(user, confirmed);
  return db.transaction(async (tx) => {
    const [row] = await tx.select().from(userTotp).where(eq(userTotp.userId, user.id)).for("update");
    if (!row?.pendingEnc) throw new UserError("Start again: scan the new QR code.");
    const secret = decrypt(row.pendingEnc, place(row.id, "pending_enc"));
    const step = stepOf(secret, digits(code));
    if (step === null) throw new UserError("That code isn't right. Type the one the app shows now, and check that the clock of your phone is right.");
    await tx.update(userTotp).set({ secretEnc: encrypt(secret, place(row.id, "secret_enc")), pendingEnc: null, enabledAt: row.enabledAt ?? new Date(), lastStep: step }).where(eq(userTotp.id, row.id));
    const codes = await replaceBackupCodes(tx, user.id);
    await logUserAction(tx, user, { action: row.enabledAt ? "account.2fa_replace" : "account.2fa_on" });
    return codes;
  });
}

const endSessions = async (tx: Tx, userId: string) => {
  const [row] = await tx.select({ v: users.sessionVersion }).from(users).where(eq(users.id, userId)).for("update");
  await tx.update(users).set({ sessionVersion: row!.v + 1 }).where(eq(users.id, userId));
};

/** After setting it up: whoever is signed in elsewhere has to sign in again, with a code. Ends this session too, so the caller starts a new one. */
export async function endOtherSessions(user: CurrentUser) {
  if (!user.twoFactor.on) throw new UserError("Set up 2FA first.");
  await db.transaction((tx) => endSessions(tx, user.id));
}

export async function renewBackupCodes(user: CurrentUser, { confirmed }: { confirmed: boolean }) {
  if (!user.twoFactor.on) throw new UserError("Set up 2FA first.");
  mustConfirm(user, confirmed);
  return db.transaction(async (tx) => {
    const codes = await replaceBackupCodes(tx, user.id);
    await logUserAction(tx, user, { action: "account.2fa_codes" });
    return codes;
  });
}

const remove = async (tx: Tx, userId: string) => {
  await tx.delete(userBackupCodes).where(eq(userBackupCodes.userId, userId));
  await tx.delete(userTotp).where(eq(userTotp.userId, userId));
};

/** Asks for both steps again, also right after signing in: a screen that was left open is not enough. */
export async function turnOffTwoFactor(user: CurrentUser, { password, code }: { password: string; code: string }) {
  if (!user.twoFactor.on) throw new UserError("2FA is off already.");
  if (user.twoFactor.required) throw new UserError("This workspace asks for 2FA from you. You can move it to a new phone, but not turn it off.");
  await confirmPassword(user, password);
  if (!(await allowAttempt("code", user.ip ?? "unknown", user.email))) throw new UserError("Too many tries. Wait 15 minutes.");
  if (code.length > 100 || !(await checkSecondStep(user.id, code))) throw new UserError("That code isn't right, or it was used already. Wait for the next one in the app and type it.");
  await db.transaction(async (tx) => {
    await remove(tx, user.id);
    await logUserAction(tx, user, { action: "account.2fa_off" });
  });
}

/** For someone who lost their phone and their backup codes. They can set it up again. */
export async function resetTwoFactor(tx: Tx, userId: string) {
  const had = await twoFactorOn(tx, userId);
  await remove(tx, userId);
  await endSessions(tx, userId);
  return had;
}

/** The same from the server itself, when nobody else can help. */
export async function resetTwoFactorByEmail(email: string) {
  await db.transaction(async (tx) => {
    const [account] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email.trim().toLowerCase()));
    if (!account) throw new UserError("Nobody has this email.");
    await resetTwoFactor(tx, account.id);
    await logActivity(tx, { workspaceId: null, actor: { id: null, label: "Server" }, action: "user.2fa_reset", target: { type: "user", id: account.id, name: email } });
  });
}

/** Checks the second step: the code of the app, or a backup code. Both work once. */
export async function checkSecondStep(userId: string, typed: string): Promise<"app" | "backup" | null> {
  const code = digits(typed).toLowerCase();
  const letters = code.replace(/-/g, "");
  if (/^[a-z0-9]{12}$/.test(letters)) {
    const codeHash = hashToken(letters.match(/.{4}/g)!.join("-"));
    const used = await db.update(userBackupCodes).set({ usedAt: new Date() }).where(and(eq(userBackupCodes.userId, userId), eq(userBackupCodes.codeHash, codeHash), isNull(userBackupCodes.usedAt))).returning({ id: userBackupCodes.id });
    return used.length ? "backup" : null;
  }
  const [row] = await db.select().from(userTotp).where(and(eq(userTotp.userId, userId), isNotNull(userTotp.enabledAt)));
  if (!row?.secretEnc) return null;
  const step = stepOf(decrypt(row.secretEnc, place(row.id, "secret_enc")), code, row.lastStep);
  if (step === null) return null;
  // Two at the same time with the same code: only one gets in.
  const used = await db.update(userTotp).set({ lastStep: step }).where(and(eq(userTotp.id, row.id), lt(userTotp.lastStep, step))).returning({ id: userTotp.id });
  return used.length ? "app" : null;
}
