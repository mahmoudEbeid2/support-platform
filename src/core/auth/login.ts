import { and, eq, isNull, sql } from "drizzle-orm";
import { logActivity } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { users, workspaceMembers } from "@/core/users/schema";
import { email as emailSchema } from "@/core/validation";
import { verifyPassword } from "./password";
import { allowAttempt } from "./rate-limit";
import { consumeAuthToken } from "./tokens";

export interface SignedIn {
  id: string;
  email: string;
  sessionVersion: number;
}

async function findAccount(where: ReturnType<typeof eq>) {
  const [row] = await db
    .select({ user: users, workspaceId: workspaceMembers.workspaceId, status: workspaceMembers.status })
    .from(users)
    .leftJoin(workspaceMembers, eq(workspaceMembers.userId, users.id))
    .where(and(where, isNull(users.disabledAt)))
    // Active memberships first.
    .orderBy(workspaceMembers.status, workspaceMembers.createdAt)
    .limit(1);
  return row ?? null;
}
type Account = NonNullable<Awaited<ReturnType<typeof findAccount>>>;

async function logFailure(reason: string, method: string, label: string, account: Account | null, ip: string) {
  await logActivity(db, {
    workspaceId: account?.workspaceId ?? null,
    actor: { id: account?.user.id ?? null, label },
    action: "auth.login_failed",
    target: account ? { type: "user", id: account.user.id, name: account.user.email } : undefined,
    ip,
    data: { reason, method },
  });
  return null;
}

async function logSuccess(method: string, { user, workspaceId }: Account, ip: string): Promise<SignedIn> {
  await logActivity(db, {
    workspaceId,
    actor: { id: user.id, label: user.email },
    action: "auth.login",
    target: { type: "user", id: user.id, name: user.email },
    ip,
    data: { method },
  });
  return { id: user.id, email: user.email, sessionVersion: user.sessionVersion };
}

/** Returns null for every kind of failure; the reason is only in the log. */
export async function signInWithPassword(rawEmail: string, password: string, ip: string): Promise<SignedIn | null> {
  const parsed = emailSchema.safeParse(rawEmail);
  if (!parsed.success || !password || password.length > 200) return null;
  const email = parsed.data;
  const allowed = await allowAttempt("login", ip, email);
  const account = await findAccount(eq(users.email, email));
  if (!allowed) return logFailure("rate_limited", "password", email, account, ip);
  const ok = await verifyPassword(password, account?.user.passwordHash);
  if (!ok || !account) return logFailure(account ? "wrong_password" : "unknown_email", "password", email, account, ip);
  if (account.status !== "active") return logFailure("disabled", "password", email, account, ip);
  return logSuccess("password", account, ip);
}

export async function signInWithMagicToken(token: string, ip: string): Promise<SignedIn | null> {
  if (!token || token.length > 200) return null;
  if (!(await allowAttempt("token", ip))) return logFailure("rate_limited", "magic", "unknown", null, ip);
  const userId = await consumeAuthToken(db, token, "magic");
  const account = userId ? await findAccount(eq(users.id, userId)) : null;
  if (!account) return logFailure("invalid_link", "magic", "unknown", null, ip);
  if (account.status !== "active") return logFailure("disabled", "magic", account.user.email, account, ip);
  await db
    .update(users)
    .set({ emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())` })
    .where(eq(users.id, account.user.id));
  return logSuccess("magic", account, ip);
}
