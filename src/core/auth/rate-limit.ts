import { and, count, desc, eq, gt, sql } from "drizzle-orm";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { loginAttempts } from "@/core/users/schema";

const WINDOW_MINUTES = 15;
const LIMITS = {
  login: { ip: 50, email: 10 },
  // Emails we send on request: reset and magic links.
  email: { ip: 20, email: 4 },
  token: { ip: 50, email: Infinity },
  /** Six digits can be guessed, so only a few tries. */
  code: { ip: 50, email: 5 },
} as const;

export interface LoginTries {
  /** Before the pause. */
  left: number;
  /** Null: not on pause. */
  lockedUntil: Date | null;
  windowMinutes: number;
}

/** What `allowAttempt("login", …)` will say next. Only looks. The email doesn't have to belong to anyone. */
export async function loginTries(ip: string, email?: string, now = new Date()): Promise<LoginTries> {
  const keys = [{ key: `login:ip:${ip}`, max: LIMITS.login.ip as number }, ...(email ? [{ key: `login:email:${email}`, max: LIMITS.login.email }] : [])];
  const window = WINDOW_MINUTES * 60_000;
  const states = await Promise.all(
    keys.map(async ({ key, max }) => {
      const last = await db
        .select({ at: loginAttempts.at })
        .from(loginAttempts)
        .where(and(eq(loginAttempts.key, key), gt(loginAttempts.at, new Date(now.getTime() - window))))
        .orderBy(desc(loginAttempts.at))
        .limit(max);
      // It opens again when the oldest of the last `max` tries leaves the window.
      return { left: max - last.length, until: last.length === max ? last.at(-1)!.at.getTime() + window : 0 };
    }),
  );
  const until = Math.max(...states.map((s) => s.until));
  return { left: Math.min(...states.map((s) => s.left)), lockedUntil: until ? new Date(until) : null, windowMinutes: WINDOW_MINUTES };
}

/** Records the attempt first, then counts, so parallel requests can't slip through. */
export async function allowAttempt(kind: keyof typeof LIMITS, ip: string, email?: string) {
  const keys = [{ key: `${kind}:ip:${ip}`, max: LIMITS[kind].ip as number }];
  if (email) keys.push({ key: `${kind}:email:${email}`, max: LIMITS[kind].email });
  await db.insert(loginAttempts).values(keys.map(({ key }) => ({ key })));
  const since = new Date(Date.now() - WINDOW_MINUTES * 60_000);
  const counts = await Promise.all(
    keys.map(({ key }) =>
      db
        .select({ n: count() })
        .from(loginAttempts)
        .where(and(eq(loginAttempts.key, key), gt(loginAttempts.at, since))),
    ),
  );
  return keys.every(({ max }, i) => (counts[i]?.[0]?.n ?? 0) <= max);
}

/** Too many at once. It works again later. */
export class LimitError extends UserError {}

/** Things a person starts that work on other servers. All the limits have to allow it, and only then it counts. */
export async function limitTo(limits: { key: string; max: number; minutes: number }[], tooMany: string, now = new Date()) {
  const ok = await db.transaction(async (tx) => {
    // Always in the same order, so two of them never wait for each other.
    for (const { key } of [...limits].sort((a, b) => (a.key < b.key ? -1 : 1))) await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${key}))`);
    for (const { key, max, minutes } of limits) if ((await tx.$count(loginAttempts, and(eq(loginAttempts.key, key), gt(loginAttempts.at, new Date(now.getTime() - minutes * 60_000))))) >= max) return false;
    await tx.insert(loginAttempts).values(limits.map(({ key }) => ({ key, at: now })));
    return true;
  });
  if (!ok) throw new LimitError(tooMany);
}
