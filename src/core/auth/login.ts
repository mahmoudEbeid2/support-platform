import { and, eq, isNull, sql } from "drizzle-orm";
import { logActivity } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { checkSecondStep, twoFactorOn } from "@/core/two-factor/service";
import { users, workspaceMembers } from "@/core/users/schema";
import { email as emailSchema } from "@/core/validation";
import { verifyPassword } from "./password";
import { allowAttempt } from "./rate-limit";
import { consumeAuthToken, tokenOwner } from "./tokens";

export interface SignedIn {
  id: string;
  email: string;
  sessionVersion: number;
  /** The password or the link was right, and now the code of the authenticator app is needed. */
  needsCode: boolean;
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
  const needsCode = !["app", "backup"].includes(method) && (await twoFactorOn(db, user.id));
  const signedIn = { id: user.id, email: user.email, sessionVersion: user.sessionVersion, needsCode };
  // Not signed in yet.
  if (needsCode) return signedIn;
  await logActivity(db, {
    workspaceId,
    actor: { id: user.id, label: user.email },
    action: "auth.login",
    target: { type: "user", id: user.id, name: user.email },
    ip,
    data: { method },
  });
  return signedIn;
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

/** The second step. `token` says that the first one was right. It stays valid for another try. */
export async function signInWithCode(token: string, code: string, ip: string): Promise<SignedIn | "expired" | "limited" | null> {
  const userId = token.length <= 200 ? await tokenOwner(token, "code") : null;
  const account = userId ? await findAccount(eq(users.id, userId)) : null;
  if (!account || account.status !== "active") return "expired";
  const { email } = account.user;
  if (!(await allowAttempt("code", ip, email))) {
    await logFailure("rate_limited", "code", email, account, ip);
    return "limited";
  }
  const how = code.length <= 100 ? await checkSecondStep(account.user.id, code) : null;
  if (!how) return logFailure("wrong_code", "code", email, account, ip);
  if (!(await consumeAuthToken(db, token, "code"))) return "expired";
  return logSuccess(how, account, ip);
}

/** Who a new session is for. */
export async function openSession(token: string): Promise<SignedIn | null> {
  const userId = token && token.length <= 200 ? await consumeAuthToken(db, token, "session") : null;
  const account = userId ? await findAccount(eq(users.id, userId)) : null;
  return account?.status === "active" ? { id: account.user.id, email: account.user.email, sessionVersion: account.user.sessionVersion, needsCode: false } : null;
}
