import { createHash, randomBytes } from "node:crypto";
import { and, eq, gt, isNull } from "drizzle-orm";
import { db, type Executor } from "@/core/db/client";
import { authTokens } from "@/core/users/schema";

export const newToken = () => randomBytes(32).toString("base64url");
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");

export const TOKEN_MINUTES = { magic: 15, reset: 60, telegram: 15, /** The password was right, the code is still missing. */ code: 10, /** Everything was right. */ session: 1 } as const;
type Kind = keyof typeof TOKEN_MINUTES;

export async function createAuthToken(ex: Executor, userId: string, kind: Kind, minutes: number = TOKEN_MINUTES[kind]) {
  const token = newToken();
  await ex.insert(authTokens).values({
    userId,
    kind,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + minutes * 60_000),
  });
  return token;
}

/** Single use: marks the token as used and returns its user, or null. */
export async function consumeAuthToken(ex: Executor, token: string, kind: Kind) {
  const [row] = await ex
    .update(authTokens)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(authTokens.tokenHash, hashToken(token)),
        eq(authTokens.kind, kind),
        isNull(authTokens.usedAt),
        gt(authTokens.expiresAt, new Date()),
      ),
    )
    .returning({ userId: authTokens.userId });
  return row?.userId ?? null;
}

/** Whose token it is, without using it. */
export async function tokenOwner(token: string, kind: Kind) {
  const [row] = await db
    .select({ userId: authTokens.userId })
    .from(authTokens)
    .where(
      and(
        eq(authTokens.tokenHash, hashToken(token)),
        eq(authTokens.kind, kind),
        isNull(authTokens.usedAt),
        gt(authTokens.expiresAt, new Date()),
      ),
    );
  return row?.userId ?? null;
}

export const isTokenValid = async (token: string, kind: Kind) => (await tokenOwner(token, kind)) !== null;
