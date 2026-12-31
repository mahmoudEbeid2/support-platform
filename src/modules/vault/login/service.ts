import { and, asc, eq, isNotNull, isNull } from "drizzle-orm";
import pLimit from "p-limit";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { limitTo } from "@/core/auth/rate-limit";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { closeEvents, emitEvent } from "@/core/events/service";
import type { JobContext, JobResult } from "@/core/modules/types";
import { can, type CurrentUser } from "@/core/permissions/can";
import { decrypt } from "@/core/secrets/crypto";
import { sites } from "@/core/sites/schema";
import { findMailbox, mayOpen, place } from "../items";
import { noteQuota } from "../quota";
import { siteMailboxes } from "../schema";
import { tryLogin, type LoginDeps, type Quota } from "./connect";
import { LOGIN_KINDS, loginError, loginWorks, passwordVerdict, SETTING_KEYS, type LoginResult, type MailSettings } from "./words";

type Box = typeof siteMailboxes.$inferSelect;
const loginPart = z.object({ kind: z.enum(LOGIN_KINDS), hint: z.string().max(400).optional() });
export const loginResult: z.ZodType<LoginResult> = z.object({ incoming: loginPart, outgoing: loginPart });
export interface Tested { result: LoginResult; quota?: Quota | null }

/** Opened only here and for the spam test, to log in with. It never leaves the server that way. */
export const passwordOf = (box: Pick<Box, "id" | "secretEnc">) => decrypt(box.secretEnc!, place({ type: "mailbox", id: box.id }, "secret"));

/** Who may use the saved password without seeing it. */
export async function assertMayTest(ex: Executor, user: CurrentUser, id: string) {
  if (!can(user, "vault.manage") && !(await mayOpen(ex, user, "vault.reveal", { type: "mailbox", id }))) throw new ForbiddenError("You weren't given this mailbox. Ask whoever manages the accounts.");
}

/** Another server would be told the saved password. Only someone who may see it can do that, or who types it again. */
export async function assertOwnServers(ex: Executor, user: CurrentUser, box: Box, next: Pick<MailSettings, "incomingHost" | "outgoingHost"> & { password?: string }) {
  const known = [box.incomingHost, box.outgoingHost, ""];
  if (!box.secretEnc || next.password !== undefined || [next.incomingHost, next.outgoingHost].every((h) => known.includes(h))) return;
  if (!(await mayOpen(ex, user, "vault.reveal", { type: "mailbox", id: box.id }))) throw new UserError("Type the password again: the saved one is only for the servers it was saved with.");
}

const problemOf = (box: Pick<Box, "id" | "workspaceId" | "siteId">) => ({ workspaceId: box.workspaceId, module: "vault", siteId: box.siteId });
export const closeLoginProblem = (ex: Executor, box: Pick<Box, "id" | "workspaceId" | "siteId">) => closeEvents(ex, { ...problemOf(box), types: ["vault.mailbox_login"], payload: { mailboxId: box.id } });

/** Saves how a test went. A password that worked before and is refused now is news. `by`: they see it already. */
export async function recordLogin(tx: Tx, box: Box, { result, quota }: Tested, { now = new Date(), by }: { now?: Date; by?: string } = {}) {
  const verdict = passwordVerdict(result);
  await tx.update(siteMailboxes).set({ loginTestedAt: now, loginStatus: loginWorks(result) ? "works" : "failed", loginError: loginError(result), loginResult: result, ...(verdict && { loginPassword: verdict }) }).where(eq(siteMailboxes.id, box.id));
  if (verdict === "works") await closeLoginProblem(tx, box);
  if (verdict === "wrong" && box.loginPassword === "works") {
    await emitEvent(tx, { ...problemOf(box), type: "vault.mailbox_login", dedupeKey: `vault.mailbox_login:${box.id}:${now.toISOString()}`, payload: { mailboxId: box.id, address: box.address }, except: by });
  }
  // cPanel knows it better, when it answers.
  if (quota && (box.quotaSource !== "cpanel" || box.quotaError)) await noteQuota(tx, box, quota, "imap", now);
}

/** The settings and the password are still the ones that were tested. */
async function recordIfSame(box: Box, tested: Tested, o: { now?: Date; by?: string } = {}) {
  await db.transaction(async (tx) => {
    const [now] = await tx.select().from(siteMailboxes).where(eq(siteMailboxes.id, box.id)).for("update");
    if (now && !now.archivedAt && now.secretEnc === box.secretEnc && SETTING_KEYS.every((k) => now[k] === box[k])) await recordLogin(tx, now, tested, o);
  });
}

const limitTests = (user: CurrentUser, mailbox: string) =>
  limitTo([{ key: `mailtest:user:${user.id}`, max: 10, minutes: 1 }, { key: `mailtest:box:${user.workspace.id}:${mailbox}`, max: 3, minutes: 1 }], "Too many tests at once. Wait a minute and try again.");

const said = (r: LoginResult) => (loginWorks(r) ? "works" : `failed: ${loginError(r)}`);

/** Logs in with what is saved. */
export async function testMailbox(user: CurrentUser, id: string, deps?: LoginDeps): Promise<{ address: string; result: LoginResult }> {
  const box = await findMailbox(db, user, id);
  await assertMayTest(db, user, id);
  if (box.archivedAt) throw new UserError("Restore the mailbox first.");
  if (!box.secretEnc) throw new UserError("No password is saved for this mailbox.");
  if (!box.incomingHost && !box.outgoingHost) throw new UserError("No server is saved for this mailbox. Edit it first.");
  await limitTests(user, box.address);
  const tested = await tryLogin(box, passwordOf(box), deps);
  await recordIfSame(box, tested, { by: user.id });
  await logUserAction(db, user, { action: "mailbox.test", target: { type: "mailbox", id, name: box.address }, data: { result: said(tested.result) } });
  return { address: box.address, result: tested.result };
}

/**
 * Logs in with what someone typed, before it is saved. Without a new password it uses the saved one.
 * Null: there is nothing to log in with. `onlyIfChanged`: also when nothing about the login changed.
 */
export async function testTyped(user: CurrentUser, id: string | null, input: MailSettings & { password?: string }, { onlyIfChanged = false, deps }: { onlyIfChanged?: boolean; deps?: LoginDeps } = {}): Promise<Tested | null> {
  if (!can(user, "vault.manage")) throw new ForbiddenError();
  const box = id ? await findMailbox(db, user, id) : null;
  const typed = { ...input, username: input.username || input.address };
  if (box) await assertOwnServers(db, user, box, typed);
  const password = typed.password ?? (box?.secretEnc ? passwordOf(box) : "");
  if (!password || (!typed.incomingHost && !typed.outgoingHost)) return null;
  if (onlyIfChanged && box && typed.password === undefined && SETTING_KEYS.every((k) => typed[k] === box[k])) return null;
  await limitTests(user, typed.address);
  const tested = await tryLogin(typed, password, deps);
  await logUserAction(db, user, { action: "mailbox.test", target: { type: "mailbox", id: box?.id, name: typed.address }, data: { result: said(tested.result) } });
  return tested;
}

/** Every day, all of them. One after the other on the same server, so it doesn't take us for an attack. */
export async function testAllLogins({ workspaceId, signal }: JobContext, deps?: LoginDeps): Promise<JobResult> {
  const boxes = (await db
    .select({ box: siteMailboxes })
    .from(siteMailboxes)
    .innerJoin(sites, and(eq(sites.id, siteMailboxes.siteId), isNull(sites.archivedAt)))
    .where(and(eq(siteMailboxes.workspaceId, workspaceId), isNull(siteMailboxes.archivedAt), isNotNull(siteMailboxes.secretEnc)))
    .orderBy(asc(siteMailboxes.address))).map((r) => r.box).filter((b) => b.incomingHost || b.outgoingHost);
  const servers = new Map<string, Box[]>();
  for (const b of boxes) servers.set(b.incomingHost || b.outgoingHost, [...(servers.get(b.incomingHost || b.outgoingHost) ?? []), b]);
  const limit = pLimit(4);
  const result: JobResult = { processed: 0, errors: [] };
  await Promise.all([...servers.values()].map((list) => limit(async () => {
    for (const box of list) {
      if (signal.aborted) return;
      try {
        await recordIfSame(box, await tryLogin(box, passwordOf(box), deps));
        result.processed++;
      } catch {
        // Such as a password that was saved with another key. Only the address: errors can hold anything.
        result.errors.push({ message: `${box.address}: could not be tested` });
      }
    }
  })));
  signal.throwIfAborted();
  return result;
}
