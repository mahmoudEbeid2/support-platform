import { randomUUID } from "node:crypto";
import { and, asc, eq, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ConfirmError, ForbiddenError, UserError } from "@/core/errors";
import { authorize, can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { tidyName } from "@/core/providers/providers";
import { decrypt, encrypt, parseKey } from "@/core/secrets/crypto";
import { sites } from "@/core/sites/schema";
import { roles } from "@/core/permissions/schema";
import { teamMembers, teams } from "@/core/teams/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { optionalHttpUrl, optionalUuid, uuid } from "@/core/validation";
import { countReveal, logVault } from "./audit";
import { ACCESS_STATUSES, ACCOUNT_KINDS, REVEALS_PER_HOUR, SITE_ROLES } from "./constants";
import type { FoundSite } from "./match";
import { vaultAccess, vaultAccounts, vaultAccountSites, vaultLinkRefusals } from "./schema";

const TABLE = "vault_accounts";
type Field = "secret" | "notes";
const place = (id: string, field: Field) => ({ table: TABLE, column: `${field}_enc`, id });

/* ---------- Reading ---------- */

/** The accounts someone was given, by name or through a team. */
const given = (user: CurrentUser) =>
  db
    .select({ id: vaultAccess.accountId })
    .from(vaultAccess)
    .where(or(eq(vaultAccess.userId, user.id), inArray(vaultAccess.teamId, db.select({ id: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, user.id)))));

/** Limited roles see the accounts of their sites, and those they were given. */
function visible(user: CurrentUser): SQL | undefined {
  const mine = eq(vaultAccounts.workspaceId, user.workspace.id);
  if (canEverywhere(user, "vault.read")) return mine;
  const siteIds = [...user.siteIds];
  const ofSites = siteIds.length ? inArray(vaultAccounts.id, db.select({ id: vaultAccountSites.accountId }).from(vaultAccountSites).where(inArray(vaultAccountSites.siteId, siteIds))) : undefined;
  return and(mine, or(ofSites, inArray(vaultAccounts.id, given(user))));
}

/** Everything but the password and the notes: only whether there are any. */
const COLUMNS = {
  id: vaultAccounts.id, kind: vaultAccounts.kind, name: vaultAccounts.name, provider: vaultAccounts.provider, loginUrl: vaultAccounts.loginUrl, username: vaultAccounts.username,
  hasPassword: sql<boolean>`${vaultAccounts.secretEnc} is not null`, hasNotes: sql<boolean>`${vaultAccounts.notesEnc} is not null`,
  ownerId: vaultAccounts.ownerId, passwordChangedAt: vaultAccounts.passwordChangedAt, accessStatus: vaultAccounts.accessStatus, accessNote: vaultAccounts.accessNote,
  isCritical: vaultAccounts.isCritical, archivedAt: vaultAccounts.archivedAt, createdAt: vaultAccounts.createdAt,
};

export async function listAccounts(user: CurrentUser, f: { id?: string; siteId?: string; archived?: boolean } = {}) {
  authorize(user, "vault.read");
  const ofSite = f.siteId ? inArray(vaultAccounts.id, db.select({ id: vaultAccountSites.accountId }).from(vaultAccountSites).where(eq(vaultAccountSites.siteId, f.siteId))) : undefined;
  const rows = await db.select(COLUMNS).from(vaultAccounts).where(and(visible(user), ofSite, f.id ? eq(vaultAccounts.id, f.id) : undefined, f.archived ? sql`${vaultAccounts.archivedAt} is not null` : isNull(vaultAccounts.archivedAt))).orderBy(asc(vaultAccounts.name));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const everywhere = canEverywhere(user, "vault.read");
  const [links, mine] = await Promise.all([
    db
      .select({ id: vaultAccountSites.id, accountId: vaultAccountSites.accountId, siteId: sites.id, name: sites.name, domain: sites.domain, role: vaultAccountSites.role, auto: sql<boolean>`${vaultAccountSites.linkedBy} is null`, confirmed: vaultAccountSites.confirmed })
      .from(vaultAccountSites)
      .innerJoin(sites, eq(sites.id, vaultAccountSites.siteId))
      .where(and(inArray(vaultAccountSites.accountId, ids), isNull(sites.archivedAt)))
      .orderBy(asc(sites.name)),
    given(user),
  ]);
  const own = new Set(mine.map((m) => m.id));
  return rows.map((r) => ({
    ...r,
    // Sites someone doesn't see are not named here either.
    sites: links.filter((l) => l.accountId === r.id && (everywhere || user.siteIds.has(l.siteId))),
    canReveal: user.isOwner || (can(user, "vault.reveal") && own.has(r.id)),
  }));
}
export type AccountView = Awaited<ReturnType<typeof listAccounts>>[number];

/** The sites where we can't get into something, and what. */
export async function noAccessBySite(user: CurrentUser) {
  const all = await listAccounts(user);
  const out: Record<string, (typeof SITE_ROLES)[number][]> = {};
  for (const a of all) if (a.accessStatus === "no_access") for (const s of a.sites) (out[s.siteId] ??= []).push(s.role);
  return out;
}

async function find(ex: Executor, user: CurrentUser, id: string) {
  const [row] = z.uuid().safeParse(id).success ? await ex.select().from(vaultAccounts).where(and(eq(vaultAccounts.id, id), visible(user))) : [];
  // Same answer for "doesn't exist" and "not yours".
  if (!row) throw new UserError("Account not found.");
  return row;
}

/** Whether this person may open what is inside. Owners always, others when they were given it. */
async function mayOpen(ex: Executor, user: CurrentUser, permission: "vault.reveal" | "vault.totp" | "vault.share", accountId: string) {
  if (user.isOwner) return can(user, permission);
  if (!can(user, permission)) return false;
  const [row] = await ex.select({ id: vaultAccess.id }).from(vaultAccess).where(and(
    eq(vaultAccess.accountId, accountId),
    or(eq(vaultAccess.userId, user.id), inArray(vaultAccess.teamId, db.select({ id: teamMembers.teamId }).from(teamMembers).where(eq(teamMembers.userId, user.id)))),
  )).limit(1);
  return !!row;
}

/** With who made it and who can open it, for the page of one account. */
export async function getAccount(user: CurrentUser, id: string) {
  authorize(user, "vault.read");
  const row = await find(db, user, id);
  const [view] = await listAccounts(user, { id, archived: !!row.archivedAt });
  return view!;
}

/** Everyone who could be given an account. */
export async function accessOptions(user: CurrentUser) {
  authorize(user, "vault.manage");
  const [people, teamList] = await Promise.all([
    db
      .select({ id: users.id, name: users.name, email: users.email, role: roles.name, system: roles.systemKey })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .innerJoin(roles, eq(roles.id, workspaceMembers.roleId))
      .where(and(eq(workspaceMembers.workspaceId, user.workspace.id), eq(workspaceMembers.status, "active"), isNull(users.disabledAt)))
      .orderBy(asc(users.name), asc(users.email)),
    db.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.workspaceId, user.workspace.id)).orderBy(asc(teams.name)),
  ]);
  return { people: people.map((p) => ({ id: p.id, name: p.name || p.email, email: p.email, role: p.role, isOwner: p.system === "owner" })), teams: teamList };
}

export async function accountAccess(user: CurrentUser, accountId: string) {
  authorize(user, "vault.manage");
  await find(db, user, accountId);
  return db
    .select({ userId: vaultAccess.userId, teamId: vaultAccess.teamId, user: sql<string | null>`coalesce(nullif(${users.name}, ''), ${users.email})`, team: teams.name })
    .from(vaultAccess)
    .leftJoin(users, eq(users.id, vaultAccess.userId))
    .leftJoin(teams, eq(teams.id, vaultAccess.teamId))
    .where(eq(vaultAccess.accountId, accountId));
}

/* ---------- Opening ---------- */

/** `confirmed`: they typed their own password in the last minutes, see `core/auth/confirm.ts`. */
export async function reveal(user: CurrentUser, accountId: string, field: Field, { confirmed }: { confirmed: boolean }): Promise<string> {
  authorize(user, "vault.reveal");
  const text = await db.transaction(async (tx) => {
    const row = await find(tx, user, accountId);
    if (!(await mayOpen(tx, user, "vault.reveal", accountId))) throw new ForbiddenError("You weren't given this account. Ask whoever manages the accounts.");
    if (!user.twoFactor.on) throw new UserError("Set up 2FA for your own account first.");
    if (!confirmed) throw new ConfirmError();
    const stored = field === "secret" ? row.secretEnc : row.notesEnc;
    if (!stored) throw new UserError(field === "secret" ? "No password is saved." : "There are no notes.");
    const opened = decrypt(stored, place(accountId, field));
    return (await countReveal(tx, user, "reveal", { type: "account", id: accountId, name: row.name })) ? opened : null;
  });
  // Outside: what was written down about it has to stay.
  if (text === null) throw new UserError(`You opened ${REVEALS_PER_HOUR} passwords in the last hour. Wait a while. The Owners were told.`);
  return text;
}

/** They copied what they had opened. */
export async function logCopy(user: CurrentUser, accountId: string) {
  authorize(user, "vault.reveal");
  const row = await find(db, user, accountId);
  if (!(await mayOpen(db, user, "vault.reveal", accountId))) throw new ForbiddenError();
  await logVault(db, user, "copy", { type: "account", id: accountId, name: row.name });
}

/* ---------- Writing ---------- */

export const accountInput = z.object({
  kind: z.enum(ACCOUNT_KINDS),
  name: z.string().trim().min(1, "Enter a name").max(120),
  provider: z.string().trim().max(120).default(""),
  loginUrl: optionalHttpUrl,
  username: z.string().trim().max(320).default(""),
  /** Undefined: leave it as it is. Empty: remove it. Not trimmed, a space can belong to a password. */
  password: z.string().max(1000).optional(),
  notes: z.string().max(10_000).optional(),
  ownerId: optionalUuid,
  accessStatus: z.enum(ACCESS_STATUSES).default("unknown"),
  accessNote: z.string().trim().max(300).default(""),
  isCritical: z.boolean().default(false),
});
export type AccountInput = z.input<typeof accountInput>;

const target = (id: string, name: string) => ({ type: "vault_account", id, name });

async function assertPeople(tx: Tx, workspaceId: string, userIds: string[], teamIds: string[]) {
  if (userIds.length && (await tx.$count(workspaceMembers, and(eq(workspaceMembers.workspaceId, workspaceId), inArray(workspaceMembers.userId, userIds)))) !== userIds.length) throw new UserError("One of the people is not a member.");
  if (teamIds.length && (await tx.$count(teams, and(eq(teams.workspaceId, workspaceId), inArray(teams.id, teamIds)))) !== teamIds.length) throw new UserError("Team not found.");
}

/** `sites`: the ones to link with it, and the ones that were offered and don't belong to it. */
export async function saveAccount(user: CurrentUser, accountId: string | null, input: AccountInput, sites?: { link: Pair[]; refuse: Pair[] }) {
  authorize(user, "vault.manage");
  // Nothing is saved without the key, so nobody finds out later that the password is missing.
  parseKey(process.env.VAULT_KEY);
  const { password, notes, ...rest } = accountInput.parse(input);
  const fields = { ...rest, provider: tidyName(rest.provider) };
  const id = accountId ?? randomUUID();
  await db.transaction(async (tx) => {
    const before = accountId ? await find(tx, user, accountId) : null;
    if (before?.archivedAt) throw new UserError("Restore the account first.");
    await assertPeople(tx, user.workspace.id, fields.ownerId ? [fields.ownerId] : [], []);
    const sealed = {
      ...(password !== undefined && { secretEnc: password ? encrypt(password, place(id, "secret")) : null, passwordChangedAt: password ? new Date() : null }),
      ...(notes !== undefined && { notesEnc: notes.trim() ? encrypt(notes, place(id, "notes")) : null }),
    };
    if (before) await tx.update(vaultAccounts).set({ ...fields, ...sealed }).where(eq(vaultAccounts.id, id));
    else await tx.insert(vaultAccounts).values({ id, workspaceId: user.workspace.id, ...fields, ...sealed });
    // That they changed, never what they are.
    const secrets = { ...(password !== undefined && { password: "changed" }), ...(notes !== undefined && { notes: "changed" }) };
    await logUserAction(tx, user, { action: before ? "vault.update" : "vault.create", target: target(id, fields.name), data: before ? { ...diff(before as Record<string, unknown>, fields), ...secrets } : undefined });
    await logVault(tx, user, before ? "edit" : "create", { type: "account", id, name: fields.name });
    // Who wrote the password down can look at it. Owners always can.
    if (!before && !user.isOwner) await tx.insert(vaultAccess).values({ workspaceId: user.workspace.id, accountId: id, userId: user.id });
    if (sites) {
      await linkPairs(tx, user, { id, name: fields.name }, sites.link);
      await refusePairs(tx, user.workspace.id, id, sites.refuse);
    }
  });
  return id;
}

export const accessGrant = z.object({ userIds: z.array(uuid).max(200), teamIds: z.array(uuid).max(50) });

/** Who can see the password, instead of who could before. */
export async function setAccountAccess(user: CurrentUser, accountId: string, input: z.input<typeof accessGrant>) {
  authorize(user, "vault.manage");
  const parsed = accessGrant.parse(input);
  const [userIds, teamIds] = [[...new Set(parsed.userIds)], [...new Set(parsed.teamIds)]];
  await db.transaction(async (tx) => {
    const account = await find(tx, user, accountId);
    await assertPeople(tx, user.workspace.id, userIds, teamIds);
    const old = await tx.select().from(vaultAccess).where(eq(vaultAccess.accountId, accountId));
    const gone = old.filter((a) => (a.userId ? !userIds.includes(a.userId) : !teamIds.includes(a.teamId!)));
    const added = [
      ...userIds.filter((u) => !old.some((a) => a.userId === u)).map((userId) => ({ userId, teamId: null })),
      ...teamIds.filter((t) => !old.some((a) => a.teamId === t)).map((teamId) => ({ userId: null, teamId })),
    ];
    if (!gone.length && !added.length) return;
    if (gone.length) await tx.delete(vaultAccess).where(inArray(vaultAccess.id, gone.map((g) => g.id)));
    if (added.length) await tx.insert(vaultAccess).values(added.map((a) => ({ ...a, accountId, workspaceId: user.workspace.id })));
    const ids = (list: { userId: string | null; teamId: string | null }[]) => list.map((a) => a.userId ?? a.teamId);
    await logUserAction(tx, user, { action: "vault.access", target: target(accountId, account.name), data: { added: ids(added), removed: ids(gone) } });
    await logVault(tx, user, "access", { type: "account", id: accountId, name: account.name });
  });
}

/* ---------- Sites ---------- */

export const pair = z.object({ siteId: uuid, role: z.enum(SITE_ROLES) });
export type Pair = z.infer<typeof pair>;

const refusePairs = async (tx: Tx, workspaceId: string, accountId: string, pairs: Pair[]) => {
  if (pairs.length) await tx.insert(vaultLinkRefusals).values(pairs.map(({ siteId, role }) => ({ siteId, role, workspaceId, accountId }))).onConflictDoNothing();
};

/** Many at once. A site that got another account meanwhile keeps it. */
async function linkPairs(tx: Tx, user: CurrentUser, account: { id: string; name: string }, pairs: Pair[]) {
  if (!pairs.length) return 0;
  const known = await tx.select({ id: sites.id, domain: sites.domain }).from(sites).where(and(eq(sites.workspaceId, user.workspace.id), isNull(sites.archivedAt), inArray(sites.id, pairs.map((p) => p.siteId))));
  const mine = pairs.filter((p) => known.some((s) => s.id === p.siteId));
  if (!mine.length) return 0;
  const taken = await tx.select({ id: vaultAccountSites.id, siteId: vaultAccountSites.siteId, role: vaultAccountSites.role, archivedAt: vaultAccounts.archivedAt }).from(vaultAccountSites).innerJoin(vaultAccounts, eq(vaultAccounts.id, vaultAccountSites.accountId)).where(inArray(vaultAccountSites.siteId, known.map((s) => s.id)));
  // An archived account doesn't hold its place.
  const free = taken.filter((t) => t.archivedAt && mine.some((p) => p.siteId === t.siteId && p.role === t.role)).map((t) => t.id);
  if (free.length) await tx.delete(vaultAccountSites).where(inArray(vaultAccountSites.id, free));
  const added = await tx.insert(vaultAccountSites).values(mine.map((p) => ({ ...p, workspaceId: user.workspace.id, accountId: account.id, linkedBy: user.id, confirmed: true }))).onConflictDoNothing().returning({ siteId: vaultAccountSites.siteId });
  await tx.delete(vaultLinkRefusals).where(and(eq(vaultLinkRefusals.accountId, account.id), inArray(vaultLinkRefusals.siteId, mine.map((p) => p.siteId))));
  const domains = known.filter((s) => added.some((a) => a.siteId === s.id)).map((s) => s.domain);
  if (domains.length) await logUserAction(tx, user, { action: "vault.link", target: target(account.id, account.name), data: { sites: domains } });
  return domains.length;
}

export async function linkSites(user: CurrentUser, accountId: string, pairs: Pair[]) {
  authorize(user, "vault.manage");
  const list = z.array(pair).max(2000).parse(pairs);
  return db.transaction(async (tx) => {
    const account = await find(tx, user, accountId);
    if (account.archivedAt) throw new UserError("Restore the account first.");
    return linkPairs(tx, user, account, list);
  });
}

/** The app linked these by itself, and someone looked at them. */
export async function confirmLinks(user: CurrentUser, linkIds: string[]) {
  authorize(user, "vault.manage");
  const ids = z.array(uuid).min(1).max(2000).parse(linkIds);
  await db.transaction(async (tx) => {
    const done = await tx.update(vaultAccountSites).set({ confirmed: true }).where(and(inArray(vaultAccountSites.id, ids), eq(vaultAccountSites.workspaceId, user.workspace.id), eq(vaultAccountSites.confirmed, false))).returning();
    for (const accountId of new Set(done.map((d) => d.accountId))) {
      const [account] = await tx.select({ name: vaultAccounts.name }).from(vaultAccounts).where(eq(vaultAccounts.id, accountId));
      const domains = await tx.selectDistinct({ domain: sites.domain }).from(sites).where(inArray(sites.id, done.filter((d) => d.accountId === accountId).map((d) => d.siteId)));
      await logUserAction(tx, user, { action: "vault.confirm", target: target(accountId, account!.name), data: { sites: domains.map((d) => d.domain) } });
    }
  });
}

/** What each site still has no account for. `accountId`: without the ones someone said don't belong to it. */
export async function withoutAccount(user: CurrentUser, list: FoundSite[], accountId?: string): Promise<FoundSite[]> {
  authorize(user, "vault.read");
  const [links, refused] = await Promise.all([
    db.select({ siteId: vaultAccountSites.siteId, role: vaultAccountSites.role }).from(vaultAccountSites).innerJoin(vaultAccounts, eq(vaultAccounts.id, vaultAccountSites.accountId)).where(and(eq(vaultAccountSites.workspaceId, user.workspace.id), isNull(vaultAccounts.archivedAt))),
    accountId ? db.select().from(vaultLinkRefusals).where(and(eq(vaultLinkRefusals.workspaceId, user.workspace.id), eq(vaultLinkRefusals.accountId, accountId))) : [],
  ]);
  const gone = new Set([...links, ...refused].map((l) => `${l.siteId}:${l.role}`));
  return list
    .map((s) => ({ ...s, found: Object.fromEntries(Object.entries(s.found).filter(([role, names]) => names.length && !gone.has(`${s.id}:${role}`))) }))
    .filter((s) => Object.keys(s.found).length > 0);
}

/** One account for each role of a site. A new one takes the place of the old one. */
export async function linkSite(user: CurrentUser, accountId: string, siteId: string, role: (typeof SITE_ROLES)[number]) {
  authorize(user, "vault.manage");
  z.enum(SITE_ROLES).parse(role);
  await db.transaction(async (tx) => {
    const account = await find(tx, user, accountId);
    if (account.archivedAt) throw new UserError("Restore the account first.");
    const [site] = await tx.select({ id: sites.id, domain: sites.domain }).from(sites).where(and(eq(sites.id, siteId), eq(sites.workspaceId, user.workspace.id)));
    if (!site) throw new UserError("Site not found.");
    const [old] = await tx.select().from(vaultAccountSites).where(and(eq(vaultAccountSites.siteId, siteId), eq(vaultAccountSites.role, role))).for("update");
    const set = { accountId, linkedBy: user.id, confirmed: true };
    await tx.insert(vaultAccountSites).values({ workspaceId: user.workspace.id, siteId, role, ...set }).onConflictDoUpdate({ target: [vaultAccountSites.siteId, vaultAccountSites.role], set });
    await tx.delete(vaultLinkRefusals).where(and(eq(vaultLinkRefusals.accountId, accountId), eq(vaultLinkRefusals.siteId, siteId), eq(vaultLinkRefusals.role, role)));
    // They chose this one instead of the other.
    if (old && old.accountId !== accountId) await refusePairs(tx, user.workspace.id, old.accountId, [{ siteId, role }]);
    await logUserAction(tx, user, { action: "vault.link", target: target(accountId, account.name), data: { site: site.domain, role } });
  });
}

export async function unlinkSiteRole(user: CurrentUser, siteId: string, role: (typeof SITE_ROLES)[number]) {
  authorize(user, "vault.manage");
  const [link] = await db.select({ id: vaultAccountSites.id }).from(vaultAccountSites).where(and(eq(vaultAccountSites.siteId, siteId), eq(vaultAccountSites.role, role), eq(vaultAccountSites.workspaceId, user.workspace.id)));
  if (link) await unlinkSite(user, link.id);
}

export async function unlinkSite(user: CurrentUser, linkId: string) {
  authorize(user, "vault.manage");
  await db.transaction(async (tx) => {
    const [gone] = await tx.delete(vaultAccountSites).where(and(eq(vaultAccountSites.id, uuid.parse(linkId)), eq(vaultAccountSites.workspaceId, user.workspace.id))).returning();
    if (!gone) return;
    // Or the next look at the site would link it again.
    await refusePairs(tx, user.workspace.id, gone.accountId, [gone]);
    const [info] = await tx.select({ name: vaultAccounts.name, domain: sites.domain }).from(vaultAccounts).innerJoin(sites, eq(sites.id, gone.siteId)).where(eq(vaultAccounts.id, gone.accountId));
    await logUserAction(tx, user, { action: "vault.unlink", target: target(gone.accountId, info!.name), data: { site: info!.domain, role: gone.role } });
  });
}

/** Nothing is ever really deleted: who opened it has to stay readable. */
export async function setAccountArchived(user: CurrentUser, accountId: string, archived: boolean) {
  authorize(user, "vault.manage");
  await db.transaction(async (tx) => {
    const account = await find(tx, user, accountId);
    if (!!account.archivedAt === archived) return;
    await tx.update(vaultAccounts).set({ archivedAt: archived ? new Date() : null }).where(eq(vaultAccounts.id, accountId));
    await logUserAction(tx, user, { action: archived ? "vault.archive" : "vault.restore", target: target(accountId, account.name) });
    await logVault(tx, user, archived ? "archive" : "restore", { type: "account", id: accountId, name: account.name });
  });
}
