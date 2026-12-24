import { CredentialsSignin, type DefaultSession, type NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { clientIp } from "./ip";
import { signInWithMagicToken, signInWithPassword, type SignedIn } from "./login";

declare module "next-auth" {
  interface Session {
    user: { id: string; sessionVersion: number } & DefaultSession["user"];
  }
  interface User {
    sessionVersion?: number;
  }
}

/** Counted from the sign-in. A session is not made longer while it is used. */
export const SESSION_DAYS = { normal: 1, remembered: 30 } as const;

const toUser = (u: SignedIn | null) => u && { id: u.id, email: u.email, sessionVersion: u.sessionVersion };

export const authConfig = (days: number): NextAuthConfig => ({
  trustHost: true, // Only reachable through Caddy.
  // For the cookie, and for the token in it: a copied cookie ends on the same day.
  session: { strategy: "jwt", maxAge: days * 24 * 60 * 60 },
  pages: { signIn: "/login", error: "/login" },
  // A wrong password is not a server error: it's in the activity log.
  logger: { error: (err) => (err instanceof CredentialsSignin ? undefined : console.error("[auth]", err)) },
  providers: [
    Credentials({
      id: "password",
      credentials: { email: {}, password: {} },
      authorize: async (c, req) => toUser(await signInWithPassword(String(c.email ?? ""), String(c.password ?? ""), clientIp(req.headers))),
    }),
    Credentials({
      id: "magic",
      credentials: { token: {} },
      authorize: async (c, req) => toUser(await signInWithMagicToken(String(c.token ?? ""), clientIp(req.headers))),
    }),
  ],
  callbacks: {
    jwt({ token, user }) {
      if (user) {
        token.sub = user.id;
        token.sv = user.sessionVersion;
      }
      return token;
    },
    session({ session, token }) {
      session.user.id = String(token.sub);
      session.user.sessionVersion = Number(token.sv);
      return session;
    },
  },
});
