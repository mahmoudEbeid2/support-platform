import { CredentialsSignin, type DefaultSession, type NextAuthConfig } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { openSession, type SignedIn } from "./login";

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
  trustHost: true, // AUTH_URL is the address. See src/instrumentation-node.ts for the headers of the proxy.
  // For the cookie, and for the token in it: a copied cookie ends on the same day.
  session: { strategy: "jwt", maxAge: days * 24 * 60 * 60 },
  pages: { signIn: "/login", error: "/login" },
  // A wrong password is not a server error: it's in the activity log.
  logger: { error: (err) => (err instanceof CredentialsSignin ? undefined : console.error("[auth]", err)) },
  providers: [
    // The checks are in `login.ts`. They end in a token that works once, right away: see `startSession`.
    Credentials({
      id: "session",
      credentials: { token: {} },
      authorize: async (c) => toUser(await openSession(String(c.token ?? ""))),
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
