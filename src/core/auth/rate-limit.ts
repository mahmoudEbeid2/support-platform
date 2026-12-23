import { and, count, eq, gt } from "drizzle-orm";
import { db } from "@/core/db/client";
import { loginAttempts } from "@/core/users/schema";

const WINDOW_MINUTES = 15;
const LIMITS = {
  login: { ip: 50, email: 10 },
  // Emails we send on request: reset and magic links.
  email: { ip: 20, email: 4 },
  token: { ip: 50, email: Infinity },
} as const;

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
