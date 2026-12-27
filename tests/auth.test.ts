import { desc, eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { loadCurrentUser } from "@/core/auth/context";
import { clientIp } from "@/core/auth/ip";
import { signInWithMagicToken, signInWithPassword } from "@/core/auth/login";
import { hashPassword, verifyPassword } from "@/core/auth/password";
import { allowAttempt } from "@/core/auth/rate-limit";
import { createAuthToken } from "@/core/auth/tokens";
import { db } from "@/core/db/client";
import { testOutbox } from "@/core/notifications/send";
import { requestLoginLink, resetPassword, setMemberStatus } from "@/core/users/service";
import { lastToken, setupWorkspace, unique } from "./helpers";

// Generated, so nothing that looks like a real password lives in the repo.
const PASS = unique("pw");

const lastLog = async (label: string) =>
  (await db.select().from(activityLog).where(eq(activityLog.actorLabel, label)).orderBy(desc(activityLog.createdAt)).limit(1))[0];

describe("passwords", () => {
  it("hashes and verifies", async () => {
    const hash = await hashPassword(PASS);
    expect(hash).not.toContain(PASS);
    expect(await verifyPassword(PASS, hash)).toBe(true);
    expect(await verifyPassword(`${PASS}x`, hash)).toBe(false);
    expect(await verifyPassword(PASS, null)).toBe(false);
    expect(await verifyPassword(PASS, "garbage")).toBe(false);
  });

  it("logs every sign-in with the reason, but returns only null", async () => {
    const ws = await setupWorkspace();
    const { user, member } = await ws.add("developer", { passwordHash: await hashPassword(PASS) });
    const ip = unique("ip");
    expect(await signInWithPassword(` ${user.email.toUpperCase()} `, PASS, ip)).toMatchObject({ id: user.id });
    expect(await lastLog(user.email)).toMatchObject({ action: "auth.login", ip });
    expect(await signInWithPassword(user.email, "wrong", ip)).toBeNull();
    expect((await lastLog(user.email))?.data).toMatchObject({ reason: "wrong_password" });
    const ghost = `${unique("ghost")}@example.com`;
    expect(await signInWithPassword(ghost, PASS, ip)).toBeNull();
    expect(await lastLog(ghost)).toMatchObject({ workspaceId: null, data: { reason: "unknown_email" } });
    await setMemberStatus(ws.owner.ctx, member.id, "disabled");
    expect(await signInWithPassword(user.email, PASS, ip)).toBeNull();
    expect((await lastLog(user.email))?.data).toMatchObject({ reason: "disabled" });
  });

  it("rate limits per email, even with the right password and parallel requests", async () => {
    const ws = await setupWorkspace();
    const { user } = await ws.add("developer", { passwordHash: await hashPassword(PASS) });
    await Promise.all(Array.from({ length: 10 }, (_, i) => signInWithPassword(user.email, "wrong", `ip-${i}-${user.id}`)));
    expect(await signInWithPassword(user.email, PASS, `ip-new-${user.id}`)).toBeNull();
    expect((await lastLog(user.email))?.data).toMatchObject({ reason: "rate_limited" });
  });

  it("rate limits per IP", async () => {
    const ip = unique("ip");
    const results = await Promise.all(Array.from({ length: 30 }, () => allowAttempt("email", ip)));
    expect(results.filter(Boolean).length).toBeLessThanOrEqual(20);
    expect(await allowAttempt("email", ip)).toBe(false);
  });
});

describe("links", () => {
  it("signs in once with a magic link", async () => {
    const ws = await setupWorkspace();
    await requestLoginLink(ws.owner.user.email, "magic");
    const token = lastToken();
    const tries = await Promise.all([1, 2, 3].map(() => signInWithMagicToken(token, unique("ip"))));
    expect(tries.filter(Boolean)).toHaveLength(1);
  });

  it("refuses expired links and links of another kind", async () => {
    const ws = await setupWorkspace();
    expect(await signInWithMagicToken(await createAuthToken(db, ws.owner.user.id, "magic", -1), unique("ip"))).toBeNull();
    expect(await signInWithMagicToken(await createAuthToken(db, ws.owner.user.id, "reset"), unique("ip"))).toBeNull();
  });

  it("stays silent for unknown emails", async () => {
    const before = testOutbox.length;
    await requestLoginLink(`${unique("nobody")}@example.com`, "reset");
    expect(testOutbox).toHaveLength(before);
  });

  it("resets the password and ends every session", async () => {
    const ws = await setupWorkspace();
    const { user } = ws.owner;
    expect(await loadCurrentUser(user.id, user.sessionVersion)).not.toBeNull();
    await requestLoginLink(user.email, "reset");
    const token = lastToken();
    await resetPassword(token, PASS);
    expect(await loadCurrentUser(user.id, user.sessionVersion)).toBeNull();
    expect(await signInWithPassword(user.email, PASS, unique("ip"))).not.toBeNull();
    await expect(resetPassword(token, PASS)).rejects.toThrow("no longer valid");
  });

  it("trusts only the address our proxy added", () => {
    expect(clientIp(new Headers({ "x-forwarded-for": "6.6.6.6, 1.2.3.4" }))).toBe("1.2.3.4");
  });
});
