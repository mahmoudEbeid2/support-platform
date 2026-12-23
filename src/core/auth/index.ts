import NextAuth, { CredentialsSignin, type DefaultSession } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import { signInWithMagicToken, signInWithPassword, type SignedIn } from "./login";
import { clientIp } from "./ip";

declare module "next-auth" {
  interface Session {
    user: { id: string; sessionVersion: number } & DefaultSession["user"];
  }
  interface User {
    sessionVersion?: number;
  }
}

const toUser = (u: SignedIn | null) => u && { id: u.id, email: u.email, sessionVersion: u.sessionVersion };

// No /api/auth routes: sign-in and sign-out only happen through our server actions.
export const { auth, signIn, signOut } = NextAuth({
  trustHost: true, // Only reachable through Caddy.
  session: { strategy: "jwt", maxAge: 30 * 24 * 60 * 60 },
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
