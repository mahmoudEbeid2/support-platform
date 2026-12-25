import { and, asc, count, desc, eq, gt, inArray, isNull, sql } from "drizzle-orm";
import { z } from "zod";
import { logActivity, logUserAction } from "@/core/activity/service";
import { hashPassword } from "@/core/auth/password";
import { consumeAuthToken, createAuthToken, hashToken, newToken, TOKEN_MINUTES } from "@/core/auth/tokens";
import { clients } from "@/core/clients/schema";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ConfirmError, ForbiddenError, UserError } from "@/core/errors";
import { appUrl } from "@/core/notifications/send";
import { sendDirectEmail } from "@/core/notifications/service";
import { emailConfigured } from "@/core/settings/sending";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { roles } from "@/core/permissions/schema";
import { assertCanGrant, getRole } from "@/core/permissions/service";
import { memberPermissions } from "@/core/two-factor/schema";
import { resetTwoFactor, twoFactorOn } from "@/core/two-factor/service";
import { permissionDefs } from "@/registry";
import { email, optionalUuid, password, uuid } from "@/core/validation";
import { workspaces } from "@/core/workspaces/schema";
import { invitations, users, workspaceMembers } from "./schema";

const INVITE_DAYS = 7;
const NO_EMAIL = "Email sending isn't set up yet, so no email was sent. Set it up under Settings › Email first.";

/* ---------- Members ---------- */

export async function listMembers(user: CurrentUser) {
  authorize(user, "core.users.manage");
  return db
    .select({
      id: workspaceMembers.id,
      userId: users.id,
      email: users.email,
      name: users.name,
      status: workspaceMembers.status,
      role: roles.name,
      client: clients.name,
    })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
    .leftJoin(clients, eq(clients.id, workspaceMembers.clientId))
    .where(eq(workspaceMembers.workspaceId, user.workspace.id))
    .orderBy(asc(users.email));
}

async function loadMember(ex: Executor, workspaceId: string, memberId: string) {
  const [row] = await ex
    .select({ member: workspaceMembers, user: users })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.id, memberId), eq(workspaceMembers.workspaceId, workspaceId)));
  if (!row) throw new UserError("User not found.");
  return { ...row, role: await getRole(ex, workspaceId, row.member.roleId) };
}

export async function getMember(user: CurrentUser, memberId: string) {
  authorize(user, "core.users.manage");
  const { member, user: account, role } = await loadMember(db, user.workspace.id, memberId);
  const extra = await db.select({ p: memberPermissions.permission }).from(memberPermissions).where(and(eq(memberPermissions.userId, account.id), eq(memberPermissions.workspaceId, user.workspace.id)));
  return {
    id: member.id,
    userId: account.id,
    email: account.email,
    name: account.name,
    status: member.status,
    clientId: member.clientId,
    roleId: role.id,
    role: role.name,
    siteScope: role.siteScope,
    twoFactor: await twoFactorOn(db, account.id),
    /** What can be given to one person, and whether they have it from the role or on their own. */
    extras: extraDefs().map((p) => ({ key: p.key, label: p.label, fromRole: role.isOwner || role.permissions.includes(p.key), given: extra.some((e) => e.p === p.key) })),
  };
}

const extraDefs = () => [...permissionDefs.values()].filter((p) => p.perPerson);

/** What this person may do on top of their role. The list replaces the one before. */
export async function setExtraPermissions(user: CurrentUser, memberId: string, given: string[]) {
  authorize(user, "core.users.manage");
  const workspaceId = user.workspace.id;
  const wanted = extraDefs().filter((p) => given.includes(p.key)).map((p) => p.key);
  await db.transaction(async (tx) => {
    const target = await loadMember(tx, workspaceId, memberId);
    if (target.member.userId === user.id && !user.isOwner) throw new ForbiddenError("You can't change your own permissions.");
    assertCanGrant(user, target.role);
    const mine = and(eq(memberPermissions.userId, target.user.id), eq(memberPermissions.workspaceId, workspaceId));
    const before = (await tx.select({ p: memberPermissions.permission }).from(memberPermissions).where(mine).for("update")).map((r) => r.p);
    const [added, removed] = [wanted.filter((p) => !before.includes(p)), before.filter((p) => !wanted.includes(p as never))];
    if (!added.length && !removed.length) return;
    assertCanGrant(user, { isOwner: false, permissions: [...added, ...removed] });
    if (removed.length) await tx.delete(memberPermissions).where(and(mine, inArray(memberPermissions.permission, removed)));
    if (added.length) await tx.insert(memberPermissions).values(added.map((permission) => ({ workspaceId, userId: target.user.id, permission, grantedBy: user.id })));
    await logUserAction(tx, user, { action: "user.permissions", target: { type: "user", id: target.user.id, name: target.user.email }, data: { added, removed } });
  });
}

/** For someone who lost their phone and their backup codes. */
export async function resetMemberTwoFactor(user: CurrentUser, memberId: string, { confirmed }: { confirmed: boolean }) {
  authorize(user, "core.users.manage");
  if (!confirmed) throw new ConfirmError();
  await db.transaction(async (tx) => {
    const target = await loadMember(tx, user.workspace.id, memberId);
    if (target.member.userId === user.id) throw new ForbiddenError("Change your own 2FA under Your account.");
    assertCanGrant(user, target.role);
    if (!(await resetTwoFactor(tx, target.user.id))) throw new UserError("They don't have 2FA.");
    await logUserAction(tx, user, { action: "user.2fa_reset", target: { type: "user", id: target.user.id, name: target.user.email } });
  });
}

async function assertClient(ex: Executor, workspaceId: string, clientId: string | null) {
  if (!clientId) return;
  const [row] = await ex
    .select({ id: clients.id })
    .from(clients)
    .where(and(eq(clients.id, clientId), eq(clients.workspaceId, workspaceId)));
  if (!row) throw new UserError("Client not found.");
}

const bumpSession = (ex: Executor, userId: string) =>
  ex.update(users).set({ sessionVersion: sql`${users.sessionVersion} + 1` }).where(eq(users.id, userId));

/**
 * Runs a membership change while holding a lock on the workspace, and rolls
 * back if it would leave no active Owner. Without the lock, two people could
 * demote the last two Owners at the same time.
 */
async function changeMembers(workspaceId: string, change: (tx: Tx) => Promise<void>) {
  await db.transaction(async (tx) => {
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
    await change(tx);
    const [owners] = await tx
      .select({ n: count() })
      .from(workspaceMembers)
      .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), eq(workspaceMembers.status, "active"), eq(roles.isOwner, true)));
    if (!owners!.n) throw new UserError("There must always be at least one active Owner.");
  });
}

export const memberInput = z.object({ roleId: uuid, clientId: optionalUuid });

export async function updateMember(user: CurrentUser, memberId: string, input: z.input<typeof memberInput>) {
  authorize(user, "core.users.manage");
  const { roleId, clientId } = memberInput.parse(input);
  const workspaceId = user.workspace.id;
  await changeMembers(workspaceId, async (tx) => {
    const target = await loadMember(tx, workspaceId, memberId);
    if (target.member.roleId === roleId && target.member.clientId === clientId) return;
    if (target.member.userId === user.id) throw new ForbiddenError("You can't change your own role.");
    const role = await getRole(tx, workspaceId, roleId);
    assertCanGrant(user, target.role);
    assertCanGrant(user, role);
    await assertClient(tx, workspaceId, clientId);
    await tx.update(workspaceMembers).set({ roleId, clientId }).where(eq(workspaceMembers.id, memberId));
    await bumpSession(tx, target.member.userId);
    await logUserAction(tx, user, {
      action: "user.role_change",
      target: { type: "user", id: target.user.id, name: target.user.email },
      data: { role: { from: target.role.name, to: role.name }, clientId: { from: target.member.clientId, to: clientId } },
    });
  });
}

export async function setMemberStatus(user: CurrentUser, memberId: string, status: "active" | "disabled") {
  authorize(user, "core.users.manage");
  const workspaceId = user.workspace.id;
  await changeMembers(workspaceId, async (tx) => {
    const target = await loadMember(tx, workspaceId, memberId);
    if (target.member.userId === user.id) throw new ForbiddenError("You can't disable yourself.");
    assertCanGrant(user, target.role);
    await tx.update(workspaceMembers).set({ status }).where(eq(workspaceMembers.id, memberId));
    await bumpSession(tx, target.member.userId);
    await logUserAction(tx, user, {
      action: status === "active" ? "user.enable" : "user.disable",
      target: { type: "user", id: target.user.id, name: target.user.email },
    });
  });
}

export async function sendPasswordReset(user: CurrentUser, memberId: string) {
  authorize(user, "core.users.manage");
  const target = await loadMember(db, user.workspace.id, memberId);
  assertCanGrant(user, target.role);
  if (target.member.status !== "active") throw new UserError("Enable this user first.");
  if (!(await emailConfigured(user.workspace.id))) throw new UserError(NO_EMAIL);
  try {
    await emailLoginLink(target.user, "reset", user.workspace.id);
  } catch (err) {
    console.error("[reset] email failed:", (err as Error).message);
    throw new UserError("The email could not be sent. Check the email settings.");
  }
  await logUserAction(db, user, {
    action: "user.password_reset_sent",
    target: { type: "user", id: target.user.id, name: target.user.email },
  });
}

/* ---------- Invitations ---------- */

export const inviteInput = z.object({ email, roleId: uuid, clientId: optionalUuid });

const inviteExpiry = () => new Date(Date.now() + INVITE_DAYS * 86_400_000);

async function sendInvite(to: string, inviter: CurrentUser, token: string) {
  const workspace = inviter.workspace.name;
  try {
    await sendDirectEmail(inviter.workspace.id, "invitation", {
      to,
      subject: `You're invited to ${workspace}`,
      lines: [`${inviter.name || inviter.email} invited you to join ${workspace}.`, `The link works for ${INVITE_DAYS} days.`],
      actions: [{ label: "Accept invitation", href: appUrl(`/invite?token=${token}`) }],
    });
  } catch (err) {
    console.error("[invite] email failed:", (err as Error).message);
    throw new UserError("The invitation was saved, but the email could not be sent. Check the email settings, then use Resend.");
  }
}

export async function listInvitations(user: CurrentUser) {
  authorize(user, "core.users.manage");
  return db
    .select({ id: invitations.id, email: invitations.email, role: roles.name, client: clients.name, expiresAt: invitations.expiresAt })
    .from(invitations)
    .innerJoin(roles, eq(roles.id, invitations.roleId))
    .leftJoin(clients, eq(clients.id, invitations.clientId))
    .where(and(eq(invitations.workspaceId, user.workspace.id), isNull(invitations.acceptedAt), isNull(invitations.revokedAt)))
    .orderBy(desc(invitations.createdAt));
}

export async function inviteUser(user: CurrentUser, input: z.input<typeof inviteInput>) {
  authorize(user, "core.users.manage");
  const data = inviteInput.parse(input);
  const workspaceId = user.workspace.id;
  const token = newToken();
  await db.transaction(async (tx) => {
    const role = await getRole(tx, workspaceId, data.roleId);
    assertCanGrant(user, role);
    await assertClient(tx, workspaceId, data.clientId);
    const [existing] = await tx
      .select({ id: workspaceMembers.id })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(users.email, data.email), eq(workspaceMembers.workspaceId, workspaceId)));
    if (existing) throw new UserError("This person is already a member.");
    // A new invitation replaces the pending one.
    await tx
      .update(invitations)
      .set({ revokedAt: new Date() })
      .where(
        and(
          eq(invitations.workspaceId, workspaceId),
          eq(invitations.email, data.email),
          isNull(invitations.acceptedAt),
          isNull(invitations.revokedAt),
        ),
      );
    await tx
      .insert(invitations)
      .values({ ...data, workspaceId, tokenHash: hashToken(token), expiresAt: inviteExpiry(), invitedBy: user.id });
    await logUserAction(tx, user, {
      action: "user.invite",
      target: { type: "invitation", name: data.email },
      data: { role: role.name },
    });
  });
  await sendInvite(data.email, user, token);
}

async function pendingInvitation(user: CurrentUser, ex: Executor, invitationId: string) {
  const [inv] = await ex
    .select()
    .from(invitations)
    .where(
      and(
        eq(invitations.id, invitationId),
        eq(invitations.workspaceId, user.workspace.id),
        isNull(invitations.acceptedAt),
        isNull(invitations.revokedAt),
      ),
    );
  if (!inv) throw new UserError("Invitation not found.");
  assertCanGrant(user, await getRole(ex, user.workspace.id, inv.roleId));
  return inv;
}

/** Issues a new link; the old one stops working. */
export async function resendInvitation(user: CurrentUser, invitationId: string) {
  authorize(user, "core.users.manage");
  const token = newToken();
  const inv = await db.transaction(async (tx) => {
    const row = await pendingInvitation(user, tx, invitationId);
    await tx.update(invitations).set({ tokenHash: hashToken(token), expiresAt: inviteExpiry() }).where(eq(invitations.id, row.id));
    await logUserAction(tx, user, { action: "user.invite_resend", target: { type: "invitation", id: row.id, name: row.email } });
    return row;
  });
  await sendInvite(inv.email, user, token);
}

export async function revokeInvitation(user: CurrentUser, invitationId: string) {
  authorize(user, "core.users.manage");
  await db.transaction(async (tx) => {
    const inv = await pendingInvitation(user, tx, invitationId);
    await tx.update(invitations).set({ revokedAt: new Date() }).where(eq(invitations.id, inv.id));
    await logUserAction(tx, user, { action: "user.invite_revoke", target: { type: "invitation", id: inv.id, name: inv.email } });
  });
}

const openInvitation = (token: string) =>
  and(
    eq(invitations.tokenHash, hashToken(token)),
    isNull(invitations.acceptedAt),
    isNull(invitations.revokedAt),
    gt(invitations.expiresAt, new Date()),
  );

export async function getInvitation(token: string) {
  const [row] = await db
    .select({ email: invitations.email, workspace: workspaces.name, role: roles.name, userId: users.id })
    .from(invitations)
    .innerJoin(workspaces, eq(workspaces.id, invitations.workspaceId))
    .innerJoin(roles, eq(roles.id, invitations.roleId))
    .leftJoin(users, eq(users.email, invitations.email))
    .where(openInvitation(token));
  return row ? { email: row.email, workspace: row.workspace, role: row.role, hasAccount: Boolean(row.userId) } : null;
}

export const acceptInput = z.object({
  name: z.string().trim().max(100).default(""),
  /** Optional while we can send emails: without one the person signs in with magic links. */
  password: z.union([z.literal(""), password]).default(""),
});

/** Returns a one-time sign-in token for the new member. */
export async function acceptInvitation(token: string, input: z.input<typeof acceptInput>, ip?: string) {
  const data = acceptInput.parse(input);
  const passwordHash = data.password ? await hashPassword(data.password) : null;
  return db.transaction(async (tx) => {
    const [inv] = await tx.update(invitations).set({ acceptedAt: new Date() }).where(openInvitation(token)).returning();
    if (!inv) throw new UserError("This invitation is no longer valid. Ask for a new one.");
    let [account] = await tx.select().from(users).where(eq(users.email, inv.email));
    if (account?.disabledAt) throw new UserError("This account is disabled.");
    // An existing account keeps its name and password.
    if (!account) {
      if (!passwordHash && !(await emailConfigured(inv.workspaceId))) throw new UserError("Choose a password. It is the only way to sign in here.");
      [account] = await tx
        .insert(users)
        .values({ email: inv.email, name: data.name, passwordHash, emailVerifiedAt: new Date() })
        .returning();
    }
    const added = await tx
      .insert(workspaceMembers)
      .values({ workspaceId: inv.workspaceId, userId: account!.id, roleId: inv.roleId, clientId: inv.clientId })
      .onConflictDoNothing()
      .returning();
    if (!added.length) throw new UserError("You are already a member. Sign in instead.");
    await logActivity(tx, {
      workspaceId: inv.workspaceId,
      actor: { id: account!.id, label: account!.email },
      action: "user.invite_accept",
      target: { type: "user", id: account!.id, name: account!.email },
      ip,
    });
    return createAuthToken(tx, account!.id, "magic");
  });
}

/* ---------- Self-service links ---------- */

async function emailLoginLink(account: { id: string; email: string }, kind: "magic" | "reset", workspaceId: string) {
  const token = await createAuthToken(db, account.id, kind);
  const lines = [`The link works once, for ${TOKEN_MINUTES[kind]} minutes.`, "If you didn't ask for it, ignore this email."];
  await sendDirectEmail(
    workspaceId,
    kind === "magic" ? "sign_in_link" : "password_reset",
    kind === "magic"
      ? { to: account.email, subject: "Your sign-in link", lines, actions: [{ label: "Sign in", href: appUrl(`/magic?token=${token}`) }] }
      : {
          to: account.email,
          subject: "Reset your password",
          lines,
          actions: [{ label: "Choose a new password", href: appUrl(`/reset?token=${token}`) }],
        },
  );
}

/** Silent when the email is unknown, so the form can't be used to find accounts. */
export async function requestLoginLink(address: string, kind: "magic" | "reset") {
  const [row] = await db
    .select({ id: users.id, email: users.email, workspaceId: workspaceMembers.workspaceId })
    .from(users)
    .innerJoin(workspaceMembers, and(eq(workspaceMembers.userId, users.id), eq(workspaceMembers.status, "active")))
    .where(and(eq(users.email, address), isNull(users.disabledAt)))
    .limit(1);
  if (row) await emailLoginLink(row, kind, row.workspaceId);
}

export async function resetPassword(token: string, newPassword: string, ip?: string) {
  const passwordHash = await hashPassword(password.parse(newPassword));
  await db.transaction(async (tx) => {
    const userId = await consumeAuthToken(tx, token, "reset");
    if (!userId) throw new UserError("This link is no longer valid. Ask for a new one.");
    const [account] = await tx
      .update(users)
      .set({
        passwordHash,
        sessionVersion: sql`${users.sessionVersion} + 1`,
        emailVerifiedAt: sql`coalesce(${users.emailVerifiedAt}, now())`,
      })
      .where(eq(users.id, userId))
      .returning();
    const memberships = await tx
      .select({ workspaceId: workspaceMembers.workspaceId })
      .from(workspaceMembers)
      .where(eq(workspaceMembers.userId, userId));
    for (const { workspaceId } of memberships) {
      await logActivity(tx, {
        workspaceId,
        actor: { id: userId, label: account!.email },
        action: "auth.password_reset",
        target: { type: "user", id: userId, name: account!.email },
        ip,
      });
    }
  });
}
