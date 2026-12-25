import { and, eq, inArray, or, type SQL } from "drizzle-orm";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ConfirmError, ForbiddenError, UserError } from "@/core/errors";
import { authorize, can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { decrypt, encrypt } from "@/core/secrets/crypto";
import { sites } from "@/core/sites/schema";
import { teamMembers, teams } from "@/core/teams/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { uuid } from "@/core/validation";
import { countReveal, logVault } from "./audit";
import { REVEALS_PER_HOUR } from "./constants";
import { mailboxAccess, siteMailboxes, vaultAccess, vaultAccounts, vaultAccountSites } from "./schema";

/** What accounts and mailboxes have in common: something secret, and the people who may open it. */

export type ItemType = "account" | "mailbox";
export interface ItemRef { type: ItemType; id: string }
export type Field = "secret" | "notes";
export const itemRef = z.object({ type: z.enum(["account", "mailbox"]), id: uuid });

const TABLES = { account: "vault_accounts", mailbox: "site_mailboxes" } as const;
export const place = (item: ItemRef, field: Field | "api_token") => ({ table: TABLES[item.type], column: `${field}_enc`, id: item.id });

/** Undefined: leave it as it is. Empty: remove it. */
export const sealed = (item: ItemRef, { password, notes }: { password?: string; notes?: string }) => ({
  ...(password !== undefined && { secretEnc: password ? encrypt(password, place(item, "secret")) : null, passwordChangedAt: password ? new Date() : null }),
  ...(notes !== undefined && { notesEnc: notes.trim() ? encrypt(notes, place(item, "notes")) : null }),
});
/** For the activity: that they changed, never what they are. */
export const secretsChanged = ({ password, notes }: { password?: string; notes?: string }) => ({ ...(password !== undefined && { password: "changed" }), ...(notes !== undefined && { notes: "changed" }) });

export const activityTarget = (type: ItemType, id: string, name: string) => ({ type: type === "account" ? "vault_account" : "mailbox", id, name });

/* ---------- Who sees what ---------- */

const myTeams = (user: CurrentUser) => db.select({ teamId: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, user.id));

/** What someone was given, by name or through a team. */
export const given = (user: CurrentUser, type: ItemType) =>
  type === "account"
    ? db.select({ id: vaultAccess.accountId }).from(vaultAccess).where(or(eq(vaultAccess.userId, user.id), inArray(vaultAccess.teamId, myTeams(user))))
    : db.select({ id: mailboxAccess.mailboxId }).from(mailboxAccess).where(or(eq(mailboxAccess.userId, user.id), inArray(mailboxAccess.teamId, myTeams(user))));

/** Limited roles see the accounts of their sites, and those they were given. */
export function visibleAccounts(user: CurrentUser): SQL | undefined {
  const mine = eq(vaultAccounts.workspaceId, user.workspace.id);
  if (canEverywhere(user, "vault.read")) return mine;
  const siteIds = [...user.siteIds];
  const ofSites = siteIds.length ? inArray(vaultAccounts.id, db.select({ id: vaultAccountSites.accountId }).from(vaultAccountSites).where(inArray(vaultAccountSites.siteId, siteIds))) : undefined;
  return and(mine, or(ofSites, inArray(vaultAccounts.id, given(user, "account"))));
}

/** A mailbox belongs to a site, so who sees the site sees that it is there. */
export const visibleMailboxes = (user: CurrentUser): SQL | undefined =>
  and(eq(siteMailboxes.workspaceId, user.workspace.id), or(inArray(siteMailboxes.siteId, db.select({ id: sites.id }).from(sites).where(siteScope(user))), inArray(siteMailboxes.id, given(user, "mailbox"))));

export async function findAccount(ex: Executor, user: CurrentUser, id: string) {
  const [row] = z.uuid().safeParse(id).success ? await ex.select().from(vaultAccounts).where(and(eq(vaultAccounts.id, id), visibleAccounts(user))) : [];
  // Same answer for "doesn't exist" and "not yours".
  if (!row) throw new UserError("Account not found.");
  return row;
}

export async function findMailbox(ex: Executor, user: CurrentUser, id: string) {
  const [row] = z.uuid().safeParse(id).success ? await ex.select().from(siteMailboxes).where(and(eq(siteMailboxes.id, id), visibleMailboxes(user))) : [];
  if (!row) throw new UserError("Mailbox not found.");
  return row;
}

export async function findItem(ex: Executor, user: CurrentUser, item: ItemRef) {
  if (item.type === "account") return findAccount(ex, user, item.id);
  const row = await findMailbox(ex, user, item.id);
  return { ...row, name: row.address };
}

/** Whether this person may open what is inside. Owners always, others when they were given it. */
export async function mayOpen(ex: Executor, user: CurrentUser, permission: "vault.reveal" | "vault.totp" | "vault.share", item: ItemRef) {
  if (user.isOwner) return can(user, permission);
  if (!can(user, permission)) return false;
  return (await ex.select({ id: sql`1` }).from(given(user, item.type).as("mine")).where(sql`"mine".${sql.identifier(item.type === "account" ? "account_id" : "mailbox_id")} = ${item.id}`).limit(1)).length > 0;
}

/* ---------- Opening ---------- */

/** `confirmed`: they typed their own password in the last minutes, see `core/auth/confirm.ts`. */
export async function openItem(user: CurrentUser, item: ItemRef, field: Field, { confirmed }: { confirmed: boolean }): Promise<string> {
  authorize(user, "vault.reveal");
  const text = await db.transaction(async (tx) => {
    const row = await findItem(tx, user, item);
    if (!(await mayOpen(tx, user, "vault.reveal", item))) throw new ForbiddenError(`You weren't given this ${item.type}. Ask whoever manages the accounts.`);
    if (!user.twoFactor.on) throw new UserError("Set up 2FA for your own account first.");
    if (!confirmed) throw new ConfirmError();
    const stored = field === "secret" ? row.secretEnc : row.notesEnc;
    if (!stored) throw new UserError(field === "secret" ? "No password is saved." : "There are no notes.");
    const opened = decrypt(stored, place(item, field));
    return (await countReveal(tx, user, "reveal", { ...item, name: row.name })) ? opened : null;
  });
  // Outside: what was written down about it has to stay.
  if (text === null) throw new UserError(`You opened ${REVEALS_PER_HOUR} passwords in the last hour. Wait a while. The Owners were told.`);
  return text;
}

/** They copied what they had opened. */
export async function logItemCopy(user: CurrentUser, item: ItemRef) {
  authorize(user, "vault.reveal");
  const row = await findItem(db, user, item);
  if (!(await mayOpen(db, user, "vault.reveal", item))) throw new ForbiddenError();
  await logVault(db, user, "copy", { ...item, name: row.name });
}

/* ---------- Giving ---------- */

export async function assertPeople(tx: Tx, workspaceId: string, userIds: string[], teamIds: string[]) {
  if (userIds.length && (await tx.$count(workspaceMembers, and(eq(workspaceMembers.workspaceId, workspaceId), inArray(workspaceMembers.userId, userIds)))) !== userIds.length) throw new UserError("One of the people is not a member.");
  if (teamIds.length && (await tx.$count(teams, and(eq(teams.workspaceId, workspaceId), inArray(teams.id, teamIds)))) !== teamIds.length) throw new UserError("Team not found.");
}

export interface Given { userId: string | null; teamId: string | null; user: string | null; team: string | null }
const PERSON = sql<string | null>`coalesce(nullif(${users.name}, ''), ${users.email})`;

/** Who was given each of these. */
export async function accessOf(user: CurrentUser, type: ItemType, ids: string[]): Promise<Record<string, Given[]>> {
  authorize(user, "vault.manage");
  if (!ids.length) return {};
  const rows = type === "account"
    ? await db.select({ id: vaultAccess.accountId, userId: vaultAccess.userId, teamId: vaultAccess.teamId, user: PERSON, team: teams.name }).from(vaultAccess).leftJoin(users, eq(users.id, vaultAccess.userId)).leftJoin(teams, eq(teams.id, vaultAccess.teamId)).where(and(eq(vaultAccess.workspaceId, user.workspace.id), inArray(vaultAccess.accountId, ids)))
    : await db.select({ id: mailboxAccess.mailboxId, userId: mailboxAccess.userId, teamId: mailboxAccess.teamId, user: PERSON, team: teams.name }).from(mailboxAccess).leftJoin(users, eq(users.id, mailboxAccess.userId)).leftJoin(teams, eq(teams.id, mailboxAccess.teamId)).where(and(eq(mailboxAccess.workspaceId, user.workspace.id), inArray(mailboxAccess.mailboxId, ids)));
  return Object.fromEntries(ids.map((id) => [id, rows.filter((r) => r.id === id).map(({ userId, teamId, user: u, team }) => ({ userId, teamId, user: u, team }))]));
}

export const accessGrant = z.object({ userIds: z.array(uuid).max(200), teamIds: z.array(uuid).max(50) });

/** Who can see the password, instead of who could before. */
export async function setItemAccess(user: CurrentUser, item: ItemRef, input: z.input<typeof accessGrant>) {
  authorize(user, "vault.manage");
  const parsed = accessGrant.parse(input);
  const [userIds, teamIds] = [[...new Set(parsed.userIds)], [...new Set(parsed.teamIds)]];
  await db.transaction(async (tx) => {
    const row = await findItem(tx, user, item);
    await assertPeople(tx, user.workspace.id, userIds, teamIds);
    const [table, column] = item.type === "account" ? ([vaultAccess, vaultAccess.accountId] as const) : ([mailboxAccess, mailboxAccess.mailboxId] as const);
    const old = await tx.select({ id: table.id, userId: table.userId, teamId: table.teamId }).from(table).where(eq(column, item.id));
    const gone = old.filter((a) => (a.userId ? !userIds.includes(a.userId) : !teamIds.includes(a.teamId!)));
    const added = [
      ...userIds.filter((u) => !old.some((a) => a.userId === u)).map((userId) => ({ userId, teamId: null })),
      ...teamIds.filter((t) => !old.some((a) => a.teamId === t)).map((teamId) => ({ userId: null, teamId })),
    ];
    if (!gone.length && !added.length) return;
    if (gone.length) await tx.delete(table).where(inArray(table.id, gone.map((g) => g.id)));
    await giveItem(tx, user.workspace.id, item, added);
    const ids = (list: { userId: string | null; teamId: string | null }[]) => list.map((a) => a.userId ?? a.teamId);
    await logUserAction(tx, user, { action: item.type === "account" ? "vault.access" : "mailbox.access", target: activityTarget(item.type, item.id, row.name), data: { added: ids(added), removed: ids(gone) } });
    await logVault(tx, user, "access", { ...item, name: row.name });
  });
}

export async function giveItem(tx: Tx, workspaceId: string, item: ItemRef, to: { userId: string | null; teamId: string | null }[]) {
  if (!to.length) return;
  if (item.type === "account") await tx.insert(vaultAccess).values(to.map((a) => ({ ...a, workspaceId, accountId: item.id })));
  else await tx.insert(mailboxAccess).values(to.map((a) => ({ ...a, workspaceId, mailboxId: item.id })));
}
