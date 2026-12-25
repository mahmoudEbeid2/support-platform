import { and, count, desc, eq, gt } from "drizzle-orm";
import { db } from "@/core/db/client";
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
