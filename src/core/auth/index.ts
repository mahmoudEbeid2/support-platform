import NextAuth from "next-auth";
import { authConfig, SESSION_DAYS } from "./config";

// No /api/auth routes: sign-in and sign-out only happen through our server actions.
// The two differ only in how long a new session lasts. Both read each other's sessions.
const normal = NextAuth(authConfig(SESSION_DAYS.normal));
const remembered = NextAuth(authConfig(SESSION_DAYS.remembered));

export const { auth, signOut } = normal;
export const signIn = (provider: "password" | "magic", data: Record<string, string>, remember: boolean) =>
  (remember ? remembered : normal).signIn(provider, { ...data, redirect: false });
