import { and, desc, eq, gt, inArray, isNull, or, sql } from "drizzle-orm";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { limitTo } from "@/core/auth/rate-limit";
import { db, type Executor, type Tx } from "@/core/db/client";
import { isUniqueViolation } from "@/core/db/errors";
import { ConfirmError, ForbiddenError, UserError } from "@/core/errors";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { users } from "@/core/users/schema";
import { explainLogin } from "../login/explain";
import { LOGIN_WORDS } from "../login/words";
import { findMailbox, mayOpen } from "../items";
import { cleanupRuns, mailboxCleanups, siteMailboxes } from "../schema";
import { listFolders, openMail, readSpace, serverKey, type MailDeps } from "./find";
import { CLEANUP_MODES, FOLDER_ROLES, hasFilter, isForGood, OPEN_STATES, rulesText, type CleanFolder, type CleanupMode, type CleanupRules, type CleanupView, type Found } from "./words";

type Box = typeof siteMailboxes.$inferSelect;
export type Cleanup = typeof mailboxCleanups.$inferSelect;
const c = mailboxCleanups;

/* ---------- Who and what ---------- */

/** Why this mailbox can't be cleaned up, whoever asks. */
export const unfit = (box: Box) =>
  box.archivedAt ? "Restore the mailbox first." : !box.secretEnc ? "No password is saved for this mailbox." : box.incomingType !== "imap" || !box.incomingHost ? "Cleaning up needs IMAP. Edit the mailbox and choose IMAP for the incoming server." : null;

/** The mailbox, when this person may clean it up and there is a way to do it. */
export async function cleanable(ex: Executor, user: CurrentUser, id: string): Promise<Box> {
  authorize(user, "vault.cleanup");
  const box = await findMailbox(ex, user, id);
  authorize(user, "vault.cleanup", { siteId: box.siteId });
  if (!(await mayOpen(ex, user, "vault.cleanup", { type: "mailbox", id }))) throw new ForbiddenError("You weren't given this mailbox. Ask whoever manages the accounts.");
  const wrong = unfit(box);
  if (wrong) throw new UserError(wrong);
  return box;
}

const need = ({ confirmed }: { confirmed: boolean }) => {
  if (!confirmed) throw new ConfirmError();
};

/** What went wrong with the connection, in our words. */
export function mailProblem(err: unknown, box: Box) {
  const part = explainLogin(err, { protocol: "imap", host: box.incomingHost, port: box.incomingPort, security: box.incomingSecurity, username: box.username || box.address });
  return { kind: part.kind, text: [LOGIN_WORDS[part.kind], part.hint].filter(Boolean).join(". ") };
}

const today = () => new Date().toISOString().slice(0, 10);
const rulesShape = {
    emptySpam: z.boolean(), emptyTrash: z.boolean(),
    olderMonths: z.number().int().min(1).max(600).nullable(),
    before: z.iso.date().refine((d) => d <= today(), "Choose a day in the past.").nullable(),
    largerMb: z.number("Type a size in MB.").positive("Type a size in MB.").max(10_000).nullable(),
    attachments: z.boolean(),
    from: z.string().trim().max(200), subject: z.string().trim().max(200),
    folders: z.array(z.string().min(1).max(1000)).max(1000),
    skipFlagged: z.boolean(),
};
export const rulesInput: z.ZodType<CleanupRules> = z
  .object(rulesShape)
  .refine((r) => r.emptySpam || r.emptyTrash || hasFilter(r), "Choose what to clean up first.")
  .refine((r) => !hasFilter(r) || r.folders.length > 0, "Choose at least one folder to look in.");

/** For many mailboxes: kinds of folders instead of their names. */
export const manyRulesInput: z.ZodType<CleanupRules> = z
  .object({ ...rulesShape, folders: z.array(z.string()).transform((): string[] => []), olderDays: z.number().int().min(1).max(3650).nullable().default(null), roles: z.array(z.enum(FOLDER_ROLES).exclude(["drafts"])).max(10) })
  .refine((r) => r.emptySpam || r.emptyTrash || hasFilter(r), "Choose what to clean up first.")
  .refine((r) => !hasFilter(r) || r.roles.length > 0, "Choose at least one folder to look in.");

/* ---------- Before ---------- */

/** The folders to choose from, straight from the server. */
export async function cleanupFolders(user: CurrentUser, id: string, confirm: { confirmed: boolean }, deps?: MailDeps): Promise<{ folders: CleanFolder[]; usedMb: number | null; limitMb: number | null }> {
  const box = await cleanable(db, user, id);
  need(confirm);
  await limitTo([{ key: `cleanup:folders:user:${user.id}`, max: 10, minutes: 1 }, { key: `cleanup:folders:box:${id}`, max: 5, minutes: 1 }], "Too many tries at once. Wait a minute and try again.");
  let client;
  try {
    client = await openMail(box, { waitMs: 15_000, ...deps });
    const { folders } = await listFolders(client);
    const space = await readSpace(client);
    return { folders, usedMb: space?.used ?? box.quotaUsedMb, limitMb: space ? space.limit : box.quotaLimitMb };
  } catch (err) {
    throw new UserError(mailProblem(err, box).text);
  } finally {
    client?.close();
  }
}

/** What is taken away when a cleanup is over: what people wrote, and the list of messages. */
export const wiped = (found: Found | null) => ({ uids: null, lease: null, leaseUntil: null, nextAt: null, found: found && { ...found, folders: found.folders.map((f) => ({ ...f, sample: [] })) } });

/** For the run it was a part of. */
export const LOOKED_AGAIN = "Someone looked at this mailbox again in the meantime.";

/** Puts a look in the line. The worker does it, and nothing in the mailbox changes. */
export async function startPreview(user: CurrentUser, id: string, input: CleanupRules, confirm: { confirmed: boolean }): Promise<string> {
  const box = await cleanable(db, user, id);
  need(confirm);
  const rules = rulesInput.parse(input);
  await limitTo([{ key: `cleanup:user:${user.id}`, max: 20, minutes: 10 }, { key: `cleanup:box:${id}`, max: 10, minutes: 10 }], "Too many previews at once. Wait some minutes and try again.");
  try {
    return await db.transaction(async (tx) => {
      const [open] = await tx.select().from(c).where(and(eq(c.mailboxId, id), inArray(c.state, [...OPEN_STATES]))).for("update");
      if (open?.state === "running") throw new UserError("This mailbox is being cleaned up already.");
      if (open && copying(open)) throw new UserError("A copy of the last preview is still being downloaded.");
      // An older look that nobody used.
      if (open) await tx.update(c).set({ state: "cancelled", ...(open.runId && { error: LOOKED_AGAIN }), finishedAt: new Date(), ...wiped(open.found) }).where(eq(c.id, open.id));
      const [row] = await tx.insert(c).values({ workspaceId: box.workspaceId, mailboxId: id, createdBy: user.id, rules, what: rulesText(rules), server: serverKey(box) }).returning({ id: c.id });
      return row!.id;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError("Someone else just started to clean up this mailbox.");
    throw err;
  }
}

/* ---------- One of them ---------- */

/** With the mailbox it is about, for people who may clean that. */
export async function findCleanup(ex: Executor, user: CurrentUser, id: string, { lock = false } = {}) {
  authorize(user, "vault.cleanup");
  const query = ex.select().from(c).where(and(eq(c.id, id), eq(c.workspaceId, user.workspace.id)));
  const [row] = z.uuid().safeParse(id).success ? await (lock ? query.for("update") : query) : [];
  if (!row) throw new UserError("This clean-up isn't there any more.");
  return { row, box: await cleanable(ex, user, row.mailboxId) };
}

/** Only who looked at the preview goes on with it. */
function assertMine(user: CurrentUser, row: Cleanup) {
  if (row.createdBy !== user.id) throw new ForbiddenError("Someone else made this preview. Make your own one first.");
}
function assertReady(row: Cleanup): asserts row is Cleanup & { found: Found; uids: Record<string, string> } {
  if (row.state !== "ready" || !row.found || !row.uids || (row.expiresAt && row.expiresAt < new Date())) throw new UserError("This preview is too old. Make a new one.");
}
/** A download that stopped without a word is over after this. */
const COPY_LOST_MS = 3 * 60_000;
export const copying = (row: { copyState: string | null; copyAt: Date | null }) => row.copyState === "running" && !!row.copyAt && Date.now() - row.copyAt.getTime() < COPY_LOST_MS;

/** From here on messages are moved or deleted: exactly those of the preview. */
export async function startCleanup(user: CurrentUser, id: string, input: { mode: CleanupMode; typed?: string }, confirm: { confirmed: boolean }) {
  const mode = z.enum(CLEANUP_MODES).parse(input.mode);
  return db.transaction(async (tx) => {
    const { row, box } = await findCleanup(tx, user, id, { lock: true });
    need(confirm);
    assertMine(user, row);
    if (row.runId) throw new UserError("This mailbox is one of many in a preview. Start it there.");
    assertReady(row);
    if (!row.found.folders.length) throw new UserError("There is nothing to clean up.");
    if (copying(row)) throw new UserError("Wait until the copy is downloaded.");
    if (row.server !== serverKey(box)) throw new UserError("The login of this mailbox was changed since the preview. Make a new one.");
    if (mode === "delete" && input.typed?.trim().toLowerCase() !== box.address) throw new UserError(`Type ${box.address} to confirm.`);
    if (!row.found.trash && row.found.folders.some((f) => !isForGood(f.role, mode))) throw new UserError("This mailbox has no trash folder, so the messages can only be deleted for good.");
    await tx.update(c).set({ state: "running", mode, lease: null, leaseUntil: null, nextAt: null, tries: 0, cancelAsked: false, progress: row.found.folders.map((f) => ({ path: f.path, next: 0, messages: 0, bytes: 0 })) }).where(eq(c.id, id));
    await logUserAction(tx, user, { action: "mailbox.cleanup_start", target: { type: "mailbox", id: box.id, name: box.address }, data: { what: row.what, how: mode === "delete" ? "deleted for good" : "moved to Trash" } });
    return box.address;
  });
}

/** What is done stays done. Anyone who may clean this mailbox can stop it. */
export async function cancelCleanup(user: CurrentUser, id: string) {
  return db.transaction(async (tx: Tx) => {
    const { row } = await findCleanup(tx, user, id, { lock: true });
    if (row.state === "running") {
      await tx.update(c).set({ cancelAsked: true }).where(eq(c.id, id));
      return "Stopping after the messages it is working on.";
    }
    if (row.state !== "preview" && row.state !== "ready") return "It is over already.";
    await tx.update(c).set({ state: "cancelled", finishedAt: new Date(), ...wiped(row.found) }).where(eq(c.id, id));
    return "Cancelled. Nothing was changed.";
  });
}

/* ---------- For the page ---------- */

function view(user: CurrentUser, row: Cleanup, address: string, who: string): CleanupView {
  const mine = row.createdBy === user.id;
  // The worker tidies up a little later.
  const state = row.state === "ready" && row.expiresAt && row.expiresAt < new Date() ? "expired" : row.state;
  const found = row.found && { ...row.found, folders: row.found.folders.map((f) => ({ ...f, sample: mine && state === "ready" ? f.sample : [] })) };
  return {
    id: row.id, mailboxId: row.mailboxId, address, state, mode: row.mode, what: row.what, mine, who, found, progress: row.progress.map(({ path, next, messages, bytes, error }) => ({ path, next, messages, bytes, error })),
    total: row.found?.folders.reduce((n, f) => n + f.messages, 0) ?? 0,
    usedMb: row.usedMb, limitMb: row.limitMb, usedAfterMb: row.usedAfterMb,
    copy: row.copyState === "running" && !copying(row) ? "failed" : row.copyState,
    stopping: row.cancelAsked, waiting: row.state === "running" && row.tries > 0, error: row.error, finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}
export const WHO = sql<string>`coalesce(nullif(${users.name}, ''), ${users.email})`;
/** Or the policy that did it. */
const BY = sql<string>`coalesce(${cleanupRuns.policyName}, ${WHO})`;

export async function getCleanup(user: CurrentUser, id: string): Promise<CleanupView> {
  const { row, box } = await findCleanup(db, user, id);
  const [by] = await db.select({ who: BY }).from(users).leftJoin(cleanupRuns, eq(cleanupRuns.id, row.runId ?? sql`null`)).where(eq(users.id, row.createdBy));
  return view(user, row, box.address, by!.who);
}

/** By mailbox: the one that is going on, or that was over in the last day. Ask only for mailboxes this person may clean. */
export async function lastCleanups(user: CurrentUser, mailboxIds: string[]): Promise<Record<string, CleanupView>> {
  if (!mailboxIds.length) return {};
  const rows = await db
    .selectDistinctOn([c.mailboxId], { row: c, address: siteMailboxes.address, who: BY })
    .from(c)
    .innerJoin(siteMailboxes, eq(siteMailboxes.id, c.mailboxId))
    .innerJoin(users, eq(users.id, c.createdBy))
    .leftJoin(cleanupRuns, eq(cleanupRuns.id, c.runId))
    .where(and(eq(c.workspaceId, user.workspace.id), inArray(c.mailboxId, mailboxIds), or(isNull(c.runId), sql`${c.mode} is not null`), or(inArray(c.state, [...OPEN_STATES]), and(inArray(c.state, ["done", "failed", "cancelled"]), sql`${c.mode} is not null`, gt(c.finishedAt, sql`now() - interval '1 day'`)))))
    .orderBy(c.mailboxId, desc(c.createdAt));
  return Object.fromEntries(rows.map(({ row, address, who }) => [row.mailboxId, view(user, row, address, who)]));
}

export { assertMine, assertReady, need };
