import { randomBytes } from "node:crypto";
import { Auth, raw, skipCSRFCheck } from "@auth/core";
import { getToken } from "@auth/core/jwt";
import { eq } from "drizzle-orm";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { LoginForm } from "@/app/(auth)/login/login-form";
import { authConfig, SESSION_DAYS } from "@/core/auth/config";
import { loadCurrentUser } from "@/core/auth/context";
import { signInWithPassword } from "@/core/auth/login";
import { loginMessage } from "@/core/auth/login-message";
import { hashPassword } from "@/core/auth/password";
import { loginTries } from "@/core/auth/rate-limit";
import { createAuthToken } from "@/core/auth/tokens";
import { db } from "@/core/db/client";
import { emailConfigured } from "@/core/settings/sending";
import { testOutbox } from "@/core/notifications/send";
import { loginAttempts, users } from "@/core/users/schema";
import { acceptInvitation, inviteUser, sendPasswordReset, setMemberStatus } from "@/core/users/service";
import { lastToken, setupWorkspace, unique } from "./helpers";

// Server actions need a running server. Here only the look of the form counts.
vi.mock("@/core/auth/actions", () => ({ passwordLoginAction: vi.fn(), requestMagicAction: vi.fn() }));

// Generated, so nothing that looks like a real password lives in the repo.
const PASS = unique("pw");
const withoutEmail = () => {
  vi.stubEnv("RESEND_API_KEY", "");
  vi.stubEnv("EMAIL_FROM", "");
};
afterEach(() => void vi.unstubAllEnvs());

describe("without email sending", () => {
  it("needs both settings", async () => {
    // Other test files save settings for their own workspaces at the same time.
    const { workspace } = await setupWorkspace();
    expect(await emailConfigured(workspace.id)).toBe(true);
    vi.stubEnv("EMAIL_FROM", "");
    expect(await emailConfigured(workspace.id)).toBe(false);
    vi.stubEnv("EMAIL_FROM", "support@support.test");
    vi.stubEnv("RESEND_API_KEY", "");
    expect(await emailConfigured(workspace.id)).toBe(false);
  });

  it("the sign-in page only offers what works", () => {
    const page = (email: boolean) => renderToStaticMarkup(createElement(LoginForm, { next: "/", email }));
    for (const text of ["Email link", "Forgot password?"]) {
      expect(page(true)).toContain(text);
      expect(page(false)).not.toContain(text);
    }
    for (const html of [page(true), page(false)]) {
      expect(html).toContain('name="password"');
      expect(html).toContain("Keep me signed in on this device");
      expect(html).toContain("Show password");
    }
  });

  it("an admin is told why no password reset was sent", async () => {
    const ws = await setupWorkspace();
    const { member } = await ws.add("developer");
    withoutEmail();
    const before = testOutbox.length;
    await expect(sendPasswordReset(ws.owner.ctx, member.id)).rejects.toThrow("Email sending isn't set up");
    expect(testOutbox).toHaveLength(before);
  });

  it("a new member must choose a password", async () => {
    const ws = await setupWorkspace();
    await inviteUser(ws.owner.ctx, { email: `${unique("new")}@example.com`, roleId: (await ws.role("developer")).id, clientId: null });
    const token = lastToken();
    withoutEmail();
    await expect(acceptInvitation(token, { name: "New" })).rejects.toThrow("Choose a password");
    // The invitation still works after that.
    expect(await acceptInvitation(token, { name: "New", password: PASS })).toBeTruthy();
  });
});

describe("the pause after too many tries", () => {
  it("counts down, says how long, and opens again", async () => {
    const ip = unique("ip");
    // Not an account: the answer must not tell.
    const email = `${unique("ghost")}@example.com`;
    const start = Date.now();
    const say = async (now = new Date()) => loginMessage(await loginTries(ip, email, now), now);
    expect(await loginTries(ip, email)).toMatchObject({ left: 10, lockedUntil: null });
    for (let i = 0; i < 7; i++) await signInWithPassword(email, "wrong", ip);
    expect(await say()).toBe("Wrong email or password. 3 tries left before a 15-minute pause.");
    for (let i = 0; i < 2; i++) await signInWithPassword(email, "wrong", ip);
    expect(await say()).toBe("Wrong email or password. 1 try left before a 15-minute pause.");
    await signInWithPassword(email, "wrong", ip);
    expect(await say(new Date(start + 5 * 60_000))).toMatch(/^Too many tries\. You can try again in (10|11) minutes\.$/);
    expect(await say(new Date(start + 14.5 * 60_000))).toBe("Too many tries. You can try again in 1 minute.");
    expect(await loginTries(ip, email, new Date(Date.now() + 15 * 60_000))).toMatchObject({ left: 10, lockedUntil: null });
    // Another email from the same place can still try.
    expect((await loginTries(ip, `${unique("other")}@example.com`)).lockedUntil).toBeNull();
  });

  it("is over exactly when signing in works again", async () => {
    const ws = await setupWorkspace();
    const { user } = await ws.add("developer", { passwordHash: await hashPassword(PASS) });
    const ip = unique("ip");
    for (let i = 0; i < 11; i++) await signInWithPassword(user.email, "wrong", ip);
    const { lockedUntil } = await loginTries(ip, user.email);
    expect(await signInWithPassword(user.email, PASS, ip)).toBeNull();
    // That try counts too, so the pause moved. Make every try old enough.
    expect((await loginTries(ip, user.email)).lockedUntil!.getTime()).toBeGreaterThan(lockedUntil!.getTime());
    await db.update(loginAttempts).set({ at: new Date(Date.now() - 15 * 60_000 - 1000) }).where(eq(loginAttempts.key, `login:email:${user.email}`));
    await db.update(loginAttempts).set({ at: new Date(Date.now() - 15 * 60_000 - 1000) }).where(eq(loginAttempts.key, `login:ip:${ip}`));
    expect(await signInWithPassword(user.email, PASS, ip)).not.toBeNull();
  });
});

describe("keep me signed in", () => {
  const secret = randomBytes(32).toString("hex");
  /** The real sign-in, up to the cookie. */
  async function session(days: number, email: string) {
    const url = "https://support.test/api/auth/callback/session";
    const { id } = (await signInWithPassword(email, PASS, unique("ip")))!;
    const res = await Auth(
      new Request(url, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: await createAuthToken(db, id, "session") }) }),
      { ...authConfig(days), secret, basePath: "/api/auth", raw, skipCSRFCheck } as never,
    ) as unknown as { cookies: { name: string; value: string; options: { expires: Date } }[] };
    const cookie = res.cookies.find((c) => c.name.endsWith("session-token"))!;
    const token = await getToken({ req: { headers: new Headers({ cookie: `${cookie.name}=${cookie.value}` }) }, secret, secureCookie: true });
    const inDays = (ms: number) => Math.round((ms - Date.now()) / 864e5 * 100) / 100;
    return { token: token!, cookieDays: inDays(cookie.options.expires.getTime()), tokenDays: inDays(token!.exp! * 1000) };
  }

  it("makes the session longer, in the cookie and in the token", async () => {
    const ws = await setupWorkspace();
    const { user } = await ws.add("developer", { passwordHash: await hashPassword(PASS) });
    expect(SESSION_DAYS).toEqual({ normal: 1, remembered: 30 });
    expect(await session(SESSION_DAYS.normal, user.email)).toMatchObject({ cookieDays: 1, tokenDays: 1 });
    expect(await session(SESSION_DAYS.remembered, user.email)).toMatchObject({ cookieDays: 30, tokenDays: 30 });
  });

  it("still ends when the user is disabled, and doesn't come back", async () => {
    const ws = await setupWorkspace();
    const { user, member } = await ws.add("developer", { passwordHash: await hashPassword(PASS) });
    const { token } = await session(SESSION_DAYS.remembered, user.email);
    const load = () => loadCurrentUser(token.sub!, Number(token.sv));
    expect(await load()).toMatchObject({ id: user.id });
    await setMemberStatus(ws.owner.ctx, member.id, "disabled");
    expect(await load()).toBeNull();
    await setMemberStatus(ws.owner.ctx, member.id, "active");
    expect(await load()).toBeNull();
    expect((await db.select().from(users).where(eq(users.id, user.id)))[0]!.sessionVersion).toBeGreaterThan(Number(token.sv));
  });
});
