import { createHmac, timingSafeEqual } from "node:crypto";
import { eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import type { CurrentUser } from "@/core/permissions/can";
import { users } from "@/core/users/schema";
import { verifyPassword } from "./password";
import { allowAttempt } from "./rate-limit";

/** After this, someone who left their screen open has to type their password again. */
export const CONFIRM_MINUTES = 10;

const sign = (text: string) => {
  const secret = process.env.AUTH_SECRET;
  if (!secret) throw new Error("AUTH_SECRET is missing");
  return createHmac("sha256", secret).update(`confirm:${text}`).digest("base64url");
};

/** Checks the person's own password. Returns the value of a cookie that says so for a while. */
export async function confirmPassword(user: CurrentUser, password: string, now = new Date()) {
  if (!(await allowAttempt("login", user.ip ?? "unknown", user.email))) throw new UserError("Too many tries. Wait 15 minutes.");
  const [row] = await db.select({ hash: users.passwordHash, version: users.sessionVersion }).from(users).where(eq(users.id, user.id));
  if (row && !row.hash) throw new UserError("You don't have a password yet. Set one with “Forgot password” on the sign-in page.");
  if (!row || !(await verifyPassword(password, row.hash))) throw new UserError("That's not your password.");
  const text = `${user.id}.${row.version}.${now.getTime()}`;
  return `${text}.${sign(text)}`;
}

/** Whether this person typed their password lately. A new password or signing out everywhere ends it. */
export async function isConfirmed(user: CurrentUser, token: string | undefined, now = new Date()) {
  const [id, version, at, mac] = (token ?? "").split(".");
  if (!id || !version || !at || !mac) return false;
  const [given, expected] = [Buffer.from(mac), Buffer.from(sign(`${id}.${version}.${at}`))];
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return false;
  const age = now.getTime() - Number(at);
  if (id !== user.id || age < 0 || age > CONFIRM_MINUTES * 60_000) return false;
  const [row] = await db.select({ version: users.sessionVersion }).from(users).where(eq(users.id, user.id));
  return row?.version === Number(version);
}
