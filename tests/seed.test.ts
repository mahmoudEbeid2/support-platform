import { randomBytes } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { loadCurrentUser } from "@/core/auth/context";
import { signInWithPassword } from "@/core/auth/login";
import { db } from "@/core/db/client";
import { rolePermissions, roles } from "@/core/permissions/schema";
import { createFirstOwner, seedAdmin } from "@/core/users/owner";
import { users, workspaceMembers } from "@/core/users/schema";
import { workspaceModules, workspaces } from "@/core/workspaces/schema";
import { getSystemRole } from "@/core/workspaces/service";
import { addMember, sessionVersion, unique } from "./helpers";

// A database of its own, before anything connects.
vi.hoisted(() => {
  process.env.DATABASE_URL = process.env.DATABASE_URL!.replace(/_\d+$/, "_seed");
});

const secret = () => randomBytes(12).toString("hex");
const env = (o: Record<string, string | undefined> = {}) => ({
  SEED_ADMIN_EMAIL: `${unique("Admin")}@example.com`, SEED_ADMIN_NAME: "Admin", SEED_ADMIN_PASSWORD: secret(), ...o,
});
const signIn = (e: ReturnType<typeof env>) => signInWithPassword(e.SEED_ADMIN_EMAIL!, e.SEED_ADMIN_PASSWORD!, unique("ip"));
const rows = async () => ({
  workspaces: await db.select().from(workspaces),
  roles: await db.select().from(roles),
  permissions: await db.select().from(rolePermissions),
  modules: await db.select().from(workspaceModules),
  users: await db.select().from(users),
  members: await db.select().from(workspaceMembers),
});

// These tests go in order: the first one needs the empty database.

it("changes nothing when a variable is missing or the password is weak", async () => {
  await expect(seedAdmin({})).rejects.toThrow("Set SEED_ADMIN_EMAIL, SEED_ADMIN_NAME, SEED_ADMIN_PASSWORD in .env first.");
  await expect(seedAdmin(env({ SEED_ADMIN_PASSWORD: "" }))).rejects.toThrow("Set SEED_ADMIN_PASSWORD in .env first.");
  await expect(seedAdmin(env({ SEED_ADMIN_NAME: undefined }))).rejects.toThrow("Set SEED_ADMIN_NAME in");
  await expect(seedAdmin(env({ SEED_ADMIN_EMAIL: "admin" }))).rejects.toThrow("SEED_ADMIN_EMAIL: Enter a valid email.");
  const weak = secret().slice(0, 9);
  const error = await seedAdmin(env({ SEED_ADMIN_PASSWORD: weak })).catch((e: Error) => e);
  expect(String(error)).toContain("SEED_ADMIN_PASSWORD: Use at least 10 characters.");
  expect(String(error)).not.toContain(weak);
  expect((await rows()).workspaces).toEqual([]);
});

it("creates everything on the first run and nothing on the second", async () => {
  const e = env();
  expect(await seedAdmin(e)).toEqual({ email: e.SEED_ADMIN_EMAIL.toLowerCase(), result: "created" });
  const first = await rows();
  expect(first.workspaces).toHaveLength(1);
  expect(first.roles.map((r) => r.systemKey).sort()).toEqual(["admin", "client", "designer", "developer", "owner"]);
  expect(first.modules.find((m) => m.module === "monitoring")?.enabled).toBe(true);
  expect(first.permissions.length).toBeGreaterThan(0);
  expect(first.users[0]!.passwordHash).toMatch(/^scrypt\$/);
  const me = await loadCurrentUser(first.users[0]!.id);
  expect(me).toMatchObject({ name: "Admin" });
  const owner = await getSystemRole(db, first.workspaces[0]!.id, "owner");
  expect(first.members).toMatchObject([{ userId: first.users[0]!.id, roleId: owner.id, status: "active" }]);
  expect(await signIn(e)).not.toBeNull();

  // Another password and name in .env don't matter for a user who exists.
  expect(await seedAdmin({ ...e, SEED_ADMIN_NAME: "Other", SEED_ADMIN_PASSWORD: secret() })).toMatchObject({ result: "unchanged" });
  expect(await rows()).toEqual(first);
  expect(await signIn(e)).not.toBeNull();
  await expect(db.transaction((tx) => createFirstOwner(tx, { email: "x@example.com", name: "", workspace: "Two" }))).rejects.toThrow("already exists");
});

it("changes the password and signs out sessions with updatePassword", async () => {
  const e = env();
  await seedAdmin(e);
  const [user] = await db.select().from(users).where(eq(users.email, e.SEED_ADMIN_EMAIL.toLowerCase()));
  const next = { ...e, SEED_ADMIN_PASSWORD: secret() };
  expect(await seedAdmin(next, { updatePassword: true })).toMatchObject({ result: "password updated" });
  expect(await sessionVersion(user!.id)).toBe(user!.sessionVersion + 1);
  expect(await loadCurrentUser(user!.id, user!.sessionVersion)).toBeNull();
  expect(await signIn(e)).toBeNull();
  expect(await signIn(next)).not.toBeNull();
  const log = await db.select().from(activityLog).where(and(eq(activityLog.targetId, user!.id), isNull(activityLog.actorUserId))).orderBy(activityLog.createdAt);
  expect(log.map((l) => l.action).sort()).toEqual(["auth.password_reset", "user.seed"]);
  for (const secretValue of [e.SEED_ADMIN_PASSWORD, next.SEED_ADMIN_PASSWORD]) expect(JSON.stringify(log)).not.toContain(secretValue);
});

it("doesn't promote or touch someone who isn't an Owner", async () => {
  const [workspace] = await db.select().from(workspaces);
  const { user } = await addMember(workspace!.id, (await getSystemRole(db, workspace!.id, "designer")).id);
  const before = await rows();
  await expect(seedAdmin(env({ SEED_ADMIN_EMAIL: user.email }), { updatePassword: true })).rejects.toThrow("not an active Owner");
  expect(await rows()).toEqual(before);
});

it("puts back a missing system role with its permissions, and leaves the others alone", async () => {
  const [workspace] = await db.select().from(workspaces);
  const { id } = await getSystemRole(db, workspace!.id, "developer");
  const admin = await getSystemRole(db, workspace!.id, "admin");
  const had = await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, id));
  await db.delete(roles).where(eq(roles.id, id));
  await db.delete(rolePermissions).where(eq(rolePermissions.roleId, admin.id));
  await seedAdmin(env());
  const back = await getSystemRole(db, workspace!.id, "developer");
  const has = await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, back.id));
  expect(has.map((p) => p.permission).sort()).toEqual(had.map((p) => p.permission).sort());
  // Someone took these away on purpose.
  expect(await db.select().from(rolePermissions).where(eq(rolePermissions.roleId, admin.id))).toEqual([]);
});
