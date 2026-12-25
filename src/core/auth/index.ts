import { cookies } from "next/headers";
import NextAuth from "next-auth";
import { db } from "@/core/db/client";
import { authConfig, SESSION_DAYS } from "./config";
import { createAuthToken } from "./tokens";

// No /api/auth routes: sign-in and sign-out only happen through our server actions.
// The two differ only in how long a new session lasts. Both read each other's sessions.
const normal = NextAuth(authConfig(SESSION_DAYS.normal));
const remembered = NextAuth(authConfig(SESSION_DAYS.remembered));

export const { auth, signOut } = normal;

const REMEMBER = "support-remember";

/** Only after every step of signing in was right. Without `remember`, it stays as this device was. */
export async function startSession(userId: string, remember?: boolean) {
  const jar = await cookies();
  const long = remember ?? jar.get(REMEMBER)?.value === "1";
  const token = await createAuthToken(db, userId, "session");
  await (long ? remembered : normal).signIn("session", { token, redirect: false });
  jar.set(REMEMBER, long ? "1" : "0", { httpOnly: true, sameSite: "lax", secure: process.env.AUTH_URL?.startsWith("https://") ?? false, maxAge: SESSION_DAYS.remembered * 86_400, path: "/" });
}
