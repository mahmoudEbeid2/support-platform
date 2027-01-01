import { randomUUID } from "node:crypto";
import { and, asc, eq, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { tidyName } from "@/core/providers/providers";
import { parseKey } from "@/core/secrets/crypto";
import { sites } from "@/core/sites/schema";
import { email, optionalHttpUrl } from "@/core/validation";
import { logVault } from "./audit";
import { INCOMING_TYPES, SECURITIES } from "./constants";
import { activityTarget, findMailbox, given, giveItem, sealed, secretsChanged, visibleMailboxes } from "./items";
import { assertOwnServers, closeLoginProblem, recordLogin, type Tested } from "./login/service";
import { SETTING_KEYS } from "./login/words";
import { noteQuota } from "./quota";
import { siteMailboxes } from "./schema";

const m = siteMailboxes;
const COLUMNS = {
  id: m.id, siteId: m.siteId, address: m.address, provider: m.provider, webmailUrl: m.webmailUrl, username: m.username,
  hasPassword: sql<boolean>`${m.secretEnc} is not null`, hasNotes: sql<boolean>`${m.notesEnc} is not null`,
  incomingType: m.incomingType, incomingHost: m.incomingHost, incomingPort: m.incomingPort, incomingSecurity: m.incomingSecurity,
  outgoingHost: m.outgoingHost, outgoingPort: m.outgoingPort, outgoingSecurity: m.outgoingSecurity,
  quotaUsedMb: m.quotaUsedMb, quotaLimitMb: m.quotaLimitMb, quotaSource: m.quotaSource, quotaCheckedAt: m.quotaCheckedAt, quotaError: m.quotaError,
  passwordChangedAt: m.passwordChangedAt, archivedAt: m.archivedAt,
  loginTestedAt: m.loginTestedAt, loginStatus: m.loginStatus, loginResult: m.loginResult,
  spamCheckedAt: m.spamCheckedAt, spamCheck: m.spamCheck, spamTestState: m.spamTestState, spamTestAt: m.spamTestAt, spamTest: m.spamTest,
};

/** Without a site: all this person sees, for the search. */
export async function listMailboxes(user: CurrentUser, f: { siteId?: string; archived?: boolean } = {}) {
  authorize(user, "vault.read");
  const [rows, mine] = await Promise.all([
    db.select({ ...COLUMNS, site: sites.name }).from(m).innerJoin(sites, eq(sites.id, m.siteId)).where(and(visibleMailboxes(user), f.siteId ? eq(m.siteId, f.siteId) : isNull(sites.archivedAt), f.archived ? isNotNull(m.archivedAt) : isNull(m.archivedAt))).orderBy(asc(m.address)),
    given(user, "mailbox"),
  ]);
  const own = new Set(mine.map((x) => x.id));
  return rows.map((r) => {
    const canReveal = user.isOwner || (can(user, "vault.reveal") && own.has(r.id));
    const canClean = r.hasPassword && !r.archivedAt && r.incomingType === "imap" && !!r.incomingHost && can(user, "vault.cleanup", { siteId: r.siteId }) && (user.isOwner || own.has(r.id));
    return { ...r, canReveal, canClean, canTest: r.hasPassword && !r.archivedAt && (canReveal || can(user, "vault.manage")) };
  });
}
export type MailboxView = Awaited<ReturnType<typeof listMailboxes>>[number];

const host = z.string().trim().toLowerCase().max(253).regex(/^([a-z0-9-]+(\.[a-z0-9-]+)*)?$/, "Enter only the name of the server, such as mail.example.com").default("");
const port = (fallback: number) => z.preprocess((v) => (v === "" || v === undefined || v === null ? fallback : v), z.coerce.number().int().min(1).max(65_535));

const megabytes = z.preprocess((v) => (v === "" ? null : v), z.coerce.number().min(0).max(100_000_000).nullable().optional());

export const mailboxInput = z.object({
  address: email,
  provider: z.string().trim().max(120).default(""),
  webmailUrl: optionalHttpUrl,
  username: z.string().trim().max(320).default(""),
  password: z.string().max(1000).optional(),
  notes: z.string().max(10_000).optional(),
  incomingType: z.enum(INCOMING_TYPES).default("imap"),
  incomingHost: host,
  incomingPort: port(993),
  incomingSecurity: z.enum(SECURITIES).default("ssl"),
  outgoingHost: host,
  outgoingPort: port(465),
  outgoingSecurity: z.enum(SECURITIES).default("ssl"),
  /** Undefined: it comes from cPanel. */
  quotaUsedMb: megabytes,
  quotaLimitMb: megabytes,
});
type Ports = "incomingPort" | "outgoingPort" | "quotaUsedMb" | "quotaLimitMb";
type Raw = z.input<typeof mailboxInput>;
/** Without a port, the usual one. */
export type MailboxInput = Omit<Raw, Ports> & Partial<Pick<Raw, Ports>>;

async function assertFree(tx: Tx, user: CurrentUser, address: string, except?: string) {
  const [taken] = await tx.select({ site: sites.name }).from(m).innerJoin(sites, eq(sites.id, m.siteId)).where(and(eq(m.workspaceId, user.workspace.id), eq(m.address, address), isNull(m.archivedAt), except ? ne(m.id, except) : undefined));
  if (taken) throw new UserError(`${address} is saved already, for ${taken.site}. A mailbox belongs to one site.`);
}

/** `site`: the one of the transaction. Its activity and who may open it are up to the caller. */
export async function insertMailbox(tx: Tx, user: CurrentUser, site: { id: string }, { password, notes, quotaUsedMb, quotaLimitMb, ...fields }: z.output<typeof mailboxInput>) {
  await assertFree(tx, user, fields.address);
  const item = { type: "mailbox" as const, id: randomUUID() };
  const [box] = await tx.insert(m).values({ id: item.id, workspaceId: user.workspace.id, siteId: site.id, ...fields, provider: tidyName(fields.provider), username: fields.username || fields.address, ...sealed(item, { password, notes }) }).returning();
  if (quotaUsedMb != null) await noteQuota(tx, box!, { used: quotaUsedMb, limit: quotaLimitMb ?? null }, "manual");
  await logVault(tx, user, "create", { ...item, name: fields.address });
  return box!;
}

/** One, or several from a pasted text. All of them or none. `logins`: how the test before it went, in the same order. */
export async function addMailboxes(user: CurrentUser, siteId: string, inputs: MailboxInput[], logins: (Tested | null)[] = []) {
  authorize(user, "vault.manage");
  parseKey(process.env.VAULT_KEY);
  const list = z.array(mailboxInput).min(1, "Nothing to save.").max(100).parse(inputs);
  const ids: string[] = [];
  await db.transaction(async (tx) => {
    const [site] = await tx.select({ id: sites.id, domain: sites.domain }).from(sites).where(and(eq(sites.id, siteId), eq(sites.workspaceId, user.workspace.id)));
    if (!site) throw new UserError("Site not found.");
    for (const [i, input] of list.entries()) {
      const box = await insertMailbox(tx, user, site, input);
      if (logins[i] && input.password) await recordLogin(tx, box, logins[i]);
      if (!user.isOwner) await giveItem(tx, user.workspace.id, { type: "mailbox", id: box.id }, [{ userId: user.id, teamId: null }]);
      await logUserAction(tx, user, { action: "mailbox.create", target: activityTarget("mailbox", box.id, box.address), data: { site: site.domain } });
      ids.push(box.id);
    }
  });
  return ids;
}

export async function saveMailbox(user: CurrentUser, id: string, input: MailboxInput, login: Tested | null = null) {
  authorize(user, "vault.manage");
  parseKey(process.env.VAULT_KEY);
  const { password, notes, quotaUsedMb, quotaLimitMb, ...rest } = mailboxInput.parse(input);
  const fields = { ...rest, provider: tidyName(rest.provider), username: rest.username || rest.address };
  await db.transaction(async (tx) => {
    const before = await findMailbox(tx, user, id);
    if (before.archivedAt) throw new UserError("Restore the mailbox first.");
    await assertFree(tx, user, fields.address, id);
    const changed = password !== undefined || SETTING_KEYS.some((k) => fields[k] !== before[k]);
    const moved = fields.address !== before.address || fields.outgoingHost !== before.outgoingHost || fields.incomingHost !== before.incomingHost;
    await assertOwnServers(tx, user, before, { ...fields, password });
    const [after] = await tx.update(m).set({ ...fields, ...sealed({ type: "mailbox", id }, { password, notes }), ...(changed && { loginTestedAt: null, loginStatus: null, loginError: null, loginResult: null }), ...(moved && { spamCheckedAt: null, spamCheck: null, spamTestState: null, spamTestAt: null, spamTest: null }) }).where(eq(m.id, id)).returning();
    if (changed && login && after!.secretEnc) await recordLogin(tx, after!, login);
    if (quotaUsedMb !== undefined && (quotaUsedMb !== before.quotaUsedMb || (quotaLimitMb ?? null) !== before.quotaLimitMb)) await noteQuota(tx, { ...before, address: fields.address }, { used: quotaUsedMb, limit: quotaLimitMb ?? null }, "manual");
    await logUserAction(tx, user, { action: "mailbox.update", target: activityTarget("mailbox", id, fields.address), data: { ...diff(before as Record<string, unknown>, fields), ...secretsChanged({ password, notes }) } });
    await logVault(tx, user, "edit", { type: "mailbox", id, name: fields.address });
  });
}

export async function setMailboxArchived(user: CurrentUser, id: string, archived: boolean) {
  authorize(user, "vault.manage");
  await db.transaction(async (tx) => {
    const box = await findMailbox(tx, user, id);
    if (!!box.archivedAt === archived) return;
    if (!archived) await assertFree(tx, user, box.address);
    await tx.update(m).set({ archivedAt: archived ? new Date() : null }).where(eq(m.id, id));
    if (archived) await closeLoginProblem(tx, box);
    await logUserAction(tx, user, { action: archived ? "mailbox.archive" : "mailbox.restore", target: activityTarget("mailbox", id, box.address) });
    await logVault(tx, user, archived ? "archive" : "restore", { type: "mailbox", id, name: box.address });
  });
}
