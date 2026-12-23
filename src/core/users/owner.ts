import { and, asc, count, eq, isNull, sql } from "drizzle-orm";
import { logActivity } from "@/core/activity/service";
import { hashPassword } from "@/core/auth/password";
import { slugify } from "@/core/clients/service";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { roles } from "@/core/permissions/schema";
import { email as emailSchema, password as passwordSchema } from "@/core/validation";
import { workspaceModules, workspaces } from "@/core/workspaces/schema";
import { createWorkspace, ensureSystemRoles, getSystemRole } from "@/core/workspaces/service";
import { users, workspaceMembers } from "./schema";

// For the setup scripts only. Nothing here checks permissions.

async function addOwner(tx: Tx, workspaceId: string, account: { email: string; name: string; passwordHash?: string }) {
  const [known] = await tx.select().from(users).where(eq(users.email, account.email));
  const user = known ?? (await tx.insert(users).values(account).returning())[0]!;
  const role = await getSystemRole(tx, workspaceId, "owner");
  await tx.insert(workspaceMembers).values({ workspaceId, userId: user.id, roleId: role.id });
  return user;
}

/** `owner:create`: the first workspace and its Owner, who chooses the password with a link. */
export async function createFirstOwner(tx: Tx, input: { email: string; name: string; workspace: string }) {
  const [existing] = await tx.select({ n: count() }).from(workspaces);
  if (existing!.n) throw new UserError("A workspace already exists. Invite people from the app, or use the forgot password page.");
  const workspace = await createWorkspace(tx, { name: input.workspace, slug: slugify(input.workspace) });
  return addOwner(tx, workspace.id, { email: input.email, name: input.name });
}

const NAMES = ["SEED_ADMIN_EMAIL", "SEED_ADMIN_NAME", "SEED_ADMIN_PASSWORD"] as const;

function readSeed(env: Record<string, string | undefined>) {
  const missing = NAMES.filter((name) => !env[name]?.trim());
  if (missing.length) throw new UserError(`Set ${missing.join(", ")} in .env first.`);
  const [address, name, password] = NAMES.map((n) => env[n]!) as [string, string, string];
  // Only the rule goes in the error, never the value.
  const email = emailSchema.safeParse(address);
  if (!email.success) throw new UserError(`SEED_ADMIN_EMAIL: ${email.error.issues[0]!.message}.`);
  const checked = passwordSchema.safeParse(password);
  if (!checked.success) throw new UserError(`SEED_ADMIN_PASSWORD: ${checked.error.issues[0]!.message}.`);
  return { email: email.data, name: name.trim(), password: checked.data };
}

/**
 * `db:seed`: an Owner with a password from the environment. Safe to run again:
 * an existing user stays as it is, unless `updatePassword` is set.
 */
export async function seedAdmin(env: Record<string, string | undefined>, o: { updatePassword?: boolean } = {}) {
  const { email, name, password } = readSeed(env);
  const passwordHash = await hashPassword(password);
  return db.transaction(async (tx) => {
    // Two seeds at the same time must not make two workspaces.
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext('seed-admin'))`);
    const [first] = await tx.select({ id: workspaces.id }).from(workspaces).orderBy(asc(workspaces.createdAt)).limit(1);
    const workspaceId = first?.id ?? (await createWorkspace(tx, { name: "Support", slug: "support" })).id;
    await ensureSystemRoles(tx, workspaceId);

    const log = (action: string, id: string) =>
      logActivity(tx, { workspaceId, actor: { id: null, label: "db:seed" }, action, target: { type: "user", id, name: email } });
    const [known] = await tx.select({ id: users.id }).from(users).where(eq(users.email, email));
    if (!known) {
      const user = await addOwner(tx, workspaceId, { email, name, passwordHash });
      await tx
        .update(workspaceModules)
        .set({ enabled: true })
        .where(and(eq(workspaceModules.workspaceId, workspaceId), eq(workspaceModules.module, "monitoring")));
      await log("user.seed", user.id);
      return { email, result: "created" as const };
    }

    // Don't say "ready" about someone who can't manage the app, and don't promote them silently.
    const [owner] = await tx
      .select({ id: users.id })
      .from(users)
      .innerJoin(workspaceMembers, eq(workspaceMembers.userId, users.id))
      .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
      .where(
        and(
          eq(users.id, known.id), isNull(users.disabledAt), eq(workspaceMembers.workspaceId, workspaceId),
          eq(workspaceMembers.status, "active"), eq(roles.isOwner, true),
        ),
      );
    if (!owner) throw new UserError(`${email} already exists but is not an active Owner. Nothing was changed. Use another email, or change the role in the app.`);
    if (!o.updatePassword) return { email, result: "unchanged" as const };
    // The new version signs out every open session.
    await tx.update(users).set({ passwordHash, sessionVersion: sql`${users.sessionVersion} + 1` }).where(eq(users.id, known.id));
    await log("auth.password_reset", known.id);
    return { email, result: "password updated" as const };
  });
}
