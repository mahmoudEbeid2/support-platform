import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { and, asc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import type { ImapFlow } from "imapflow";
import { logActivity } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { emitEvent } from "@/core/events/service";
import { users } from "@/core/users/schema";
import type { Quota } from "../login/connect";
import { noteQuota } from "../quota";
import { cleanupRuns, mailboxCleanups, siteMailboxes, vaultEvents } from "../schema";
import { assertUsable, findMessages, fits, FolderError, openFolder, openMail, pack, readSpace, serverKey, unpack, type IntoTrash, type MailDeps } from "./find";
import { removeBatch } from "./remove";
import { mailProblem, wiped, type Cleanup } from "./service";
import { bytesFreed, howText, isForGood, MB, messagesText, READY_MINUTES, sizeText, type FolderProgress } from "./words";

const c = mailboxCleanups;
type Box = typeof siteMailboxes.$inferSelect;

export interface WorkDeps extends MailDeps {
  batch?: number;
  /** Between two batches, so a server doesn't take us for an attack. */
  pauseMs?: number;
  /** After this it goes to the back of the line, so other mailboxes get their turn. */
  sliceMs?: number;
  /** For one preview. */
  max?: number;
}
const BATCH = 200;
const PAUSE_MS = 1_000;
const SLICE_MS = 4 * 60_000;
const AT_ONCE = 3;
export const LEASE = sql`now() + interval '3 minutes'`;
const MAX_TRIES = 5;

/** Someone else has it now, or it was cancelled. */
class Lost extends Error {}

/** Nobody works on it, and it is time. */
export const waiting = and(or(isNull(c.leaseUntil), lt(c.leaseUntil, sql`now()`)), or(isNull(c.nextAt), lt(c.nextAt, sql`now()`), eq(c.cancelAsked, true)));

/** A worker that stopped in the middle loses its lease, and the next one goes on where it was. */
async function claim(workspaceId: string, state: "preview" | "running") {
  const lease = randomUUID();
  const next = db.select({ id: c.id }).from(c)
    .where(and(eq(c.workspaceId, workspaceId), isNull(c.runId), eq(c.state, state), waiting))
    .orderBy(sql`${c.nextAt} nulls first`, asc(c.createdAt)).limit(AT_ONCE).for("update", { skipLocked: true });
  const rows = await db.update(c).set({ lease, leaseUntil: LEASE }).where(inArray(c.id, next)).returning();
  return rows;
}

const ours = (row: Cleanup) => and(eq(c.id, row.id), eq(c.lease, row.lease!), eq(c.state, row.state));
async function save(row: Cleanup, change: Partial<typeof c.$inferInsert> = {}) {
  const [now] = await db.update(c).set({ leaseUntil: LEASE, ...change }).where(ours(row)).returning({ cancelAsked: c.cancelAsked });
  if (!now) throw new Lost();
  return now;
}

const boxOf = async (row: Cleanup) => (await db.select().from(siteMailboxes).where(eq(siteMailboxes.id, row.mailboxId)))[0]!;
/** It can change while it waits. */
const unusable = (row: Cleanup, box: Box) =>
  box.archivedAt ? "The mailbox was archived." : !box.secretEnc || box.incomingType !== "imap" ? "The mailbox has no password or no IMAP server any more." : row.server !== serverKey(box) ? "The login of the mailbox was changed." : null;

/** Tries again later, unless that can't help. True: it is over. */
async function failed(row: Cleanup, box: Box, err: unknown, over: (why: string) => Promise<unknown>) {
  if (err instanceof Lost) return;
  const { kind, text } = mailProblem(err, box);
  // Only the kind: an error can hold anything.
  console.error(`[cleanup] ${row.state} stopped: ${kind}`);
  const tries = row.tries + 1;
  // A wrong password that is tried again and again gets our server blocked.
  if (["auth", "private", "tls"].includes(kind) || tries >= (row.state === "preview" ? 2 : MAX_TRIES)) return void (await over(text));
  await db.update(c).set({ tries, lease: null, leaseUntil: null, nextAt: new Date(Date.now() + tries * (row.state === "preview" ? 5_000 : 60_000)) }).where(ours(row));
}

/* ---------- The look ---------- */

export async function runPreviews(workspaceId: string, deps: WorkDeps = {}) {
  const rows = await claim(workspaceId, "preview");
  await Promise.all(rows.map((row) => preview(row, deps)));
  return rows.length;
}

/** What a run wants from the look at one of its mailboxes. */
export interface PreviewOptions { max?: number; keep?: IntoTrash[] }

/** `many`: one of a run, which decides itself how long the preview is good. */
export async function preview(row: Cleanup, deps: WorkDeps, many?: PreviewOptions) {
  const box = await boxOf(row);
  const over = (error: string) => db.update(c).set({ state: "failed", error, finishedAt: new Date(), ...wiped(null) }).where(ours(row));
  let client: ImapFlow | undefined;
  try {
    const wrong = unusable(row, box);
    if (wrong) return void (await over(wrong));
    client = await openMail(box, deps);
    let saved = 0;
    const tick = async () => {
      if (Date.now() - saved < 2_000) return;
      saved = Date.now();
      await save(row);
    };
    const { found, uids } = await findMessages(client, row.rules, { now: row.createdAt, max: deps.max ?? many?.max, tick, ...(many && { samples: false, keep: many.keep }) });
    const space = await readSpace(client);
    await save(row, { state: "ready", found, uids, usedMb: space?.used ?? box.quotaUsedMb, limitMb: space ? space.limit : box.quotaLimitMb, tries: 0, lease: null, leaseUntil: null, nextAt: null, expiresAt: many ? null : new Date(Date.now() + READY_MINUTES * 60_000) });
  } catch (err) {
    await failed(row, box, err, over);
  } finally {
    client?.close();
  }
}

/** Previews that nobody used. What they showed goes too. */
const expireOld = (workspaceId: string) =>
  db.update(c).set({ state: "expired", uids: null, finishedAt: new Date(), found: sql`null` }).where(and(eq(c.workspaceId, workspaceId), eq(c.state, "ready"), lt(c.expiresAt, sql`now()`)));

/* ---------- The work ---------- */

export async function runCleanups(workspaceId: string, deps: WorkDeps = {}) {
  await expireOld(workspaceId);
  const rows = await claim(workspaceId, "running");
  await Promise.all(rows.map((row) => work(row, deps)));
  return rows.length;
}

/** Where the next messages in the trash begin. What isn't known is taken as "all of them". */
async function trashEnd(client: ImapFlow, trash: string) {
  const s = await client.status(trash, { uidNext: true, uidValidity: true }).catch(() => false as const);
  assertUsable(client);
  return s && s.uidNext ? { validity: s.uidValidity ? String(s.uidValidity) : null, next: s.uidNext } : null;
}

export async function work(row: Cleanup, deps: WorkDeps) {
  const box = await boxOf(row);
  const { batch = BATCH, pauseMs = PAUSE_MS, sliceMs = SLICE_MS } = deps;
  const until = Date.now() + sliceMs;
  const progress: FolderProgress[] = structuredClone(row.progress);
  const over = (state: "done" | "cancelled" | "failed", error: string | null, space: Quota | null = null) => finish(row, box, progress, state, error, space);
  let client: ImapFlow | undefined;
  try {
    const wrong = unusable(row, box);
    if (wrong) return void (await over("failed", wrong));
    if (row.cancelAsked && !progress.some((p) => p.messages || p.doing)) return void (await over("cancelled", null));
    client = await openMail(box, deps);
    let stop = row.cancelAsked;
    for (const folder of row.found!.folders) {
      const p = progress.find((x) => x.path === folder.path)!;
      const uids = unpack(row.uids![folder.path] ?? "");
      // A stop still has to find out how the last batch went.
      if (p.error || p.next >= uids.length || (stop && !p.doing)) continue;
      const how = { forGood: isForGood(folder.role, row.mode!), trash: row.found!.trash, inTrash: folder.role === "trash" || folder.role === "junk" };
      try {
        const opened = await openFolder(client, folder.path, false);
        if (String(opened.uidValidity) !== folder.uidValidity) throw new FolderError("The folder changed since the preview. Make a new one.");
        if (!how.forGood && how.trash && !row.intoTrash) {
          const end = await trashEnd(client, how.trash);
          row.intoTrash = { validity: end?.validity ?? null, from: end?.next ?? 1, to: null };
          await save(row, { intoTrash: row.intoTrash });
        }
        while (p.next < uids.length) {
          const part = uids.slice(p.next, p.next + batch);
          const there: { uid: number; size: number }[] = [];
          // Starred since the preview: it stays.
          for await (const m of client.fetch(pack(part), { uid: true, flags: true, size: true }, { uid: true })) if (fits(m, null, row.rules.skipFlagged)) there.push({ uid: m.uid, size: m.size ?? 0 });
          assertUsable(client);
          const now = { messages: there.length, bytes: there.reduce((n, m) => n + m.size, 0) };
          // We stopped in the middle of this one: what isn't here any more was done.
          if (p.doing) {
            p.messages += Math.max(0, p.doing.messages - now.messages);
            p.bytes += Math.max(0, p.doing.bytes - now.bytes);
            delete p.doing;
            if (stop) break;
          }
          if (now.messages) {
            p.doing = now;
            stop = (await save(row, { progress })).cancelAsked;
            if (stop) {
              delete p.doing;
              break;
            }
            await removeBatch(client, folder.path, there.map((m) => m.uid), how);
            p.messages += now.messages;
            p.bytes += now.bytes;
            delete p.doing;
          }
          p.next += part.length;
          row.tries = 0;
          stop = (await save(row, { progress, tries: 0 })).cancelAsked;
          if (stop) break;
          if (Date.now() > until) return void (await save(row, { lease: null, leaseUntil: null, nextAt: new Date() }));
          await sleep(pauseMs);
        }
      } catch (err) {
        if (!(err instanceof FolderError)) throw err;
        // The others can still work.
        delete p.doing;
        p.error = err.message;
        await save(row, { progress });
      }
    }
    if (row.intoTrash) {
      const end = await trashEnd(client, row.found!.trash!);
      if (end && end.validity === row.intoTrash.validity) await save(row, { intoTrash: { ...row.intoTrash, to: end.next } });
    }
    await over(stop ? "cancelled" : "done", null, await readSpace(client));
  } catch (err) {
    await failed(row, box, err, (why) => over("failed", why));
  } finally {
    client?.close();
  }
}

/** Says how it ended, in one transaction: the history, the news and how full the mailbox is now. */
async function finish(row: Cleanup, box: Box, progress: FolderProgress[], state: "done" | "cancelled" | "failed", error: string | null, space: Quota | null) {
  const folders = row.found!.folders.map((f) => ({ role: f.role, ...progress.find((p) => p.path === f.path)! }));
  const [messages, bytes] = [folders.reduce((n, f) => n + f.messages, 0), folders.reduce((n, f) => n + f.bytes, 0)];
  const freed = bytesFreed(folders, row.mode!);
  const problems = folders.filter((f) => f.error).length;
  const [by] = await db.select({ name: users.name, email: users.email, policy: cleanupRuns.policyName }).from(users).leftJoin(cleanupRuns, eq(cleanupRuns.id, row.runId ?? sql`null`)).where(eq(users.id, row.createdBy));
  const detail = [
    `${messagesText(messages)}, ${sizeText(bytes)} (${row.what})${messages ? `, ${howText(folders, row.mode!)}` : ""}`,
    state === "cancelled" && "stopped by hand", state === "failed" && "stopped by a problem", problems > 0 && `${problems} folder${problems === 1 ? "" : "s"} with a problem`,
  ].filter(Boolean).join(", ");
  await db.transaction(async (tx) => {
    const [closed] = await tx.update(c).set({ state, error, progress: progress.map((p) => ({ ...p, doing: undefined })), usedAfterMb: space?.used ?? null, finishedAt: new Date(), ...wiped(row.found) }).where(ours(row)).returning({ id: c.id });
    if (!closed) throw new Lost();
    // A run says it once, for all of them.
    if (!row.runId) await logActivity(tx, { workspaceId: row.workspaceId, actor: { id: row.createdBy, label: by!.email }, action: "mailbox.cleanup", target: { type: "mailbox", id: box.id, name: box.address }, data: { what: detail } });
    if (!row.runId || messages || state !== "cancelled") await tx.insert(vaultEvents).values({ workspaceId: row.workspaceId, userId: by!.policy ? null : row.createdBy, actor: by!.policy ? `Policy “${by!.policy}”` : by!.email, action: "cleanup", itemType: "mailbox", itemId: box.id, itemName: box.address, detail });
    if (space) {
      const [now] = await tx.select().from(siteMailboxes).where(eq(siteMailboxes.id, box.id)).for("update");
      await noteQuota(tx, now!, space, "imap");
    }
    if (row.runId || (!messages && state === "cancelled")) return;
    await emitEvent(tx, {
      workspaceId: row.workspaceId, module: "vault", siteId: box.siteId, type: "vault.mailbox_cleaned", dedupeKey: `vault.mailbox_cleaned:${row.id}`,
      payload: { mailboxId: box.id, address: box.address, who: by!.name || by!.email, detail, state, error, problems, freedMb: Math.round(freed / MB), usedMb: space?.used ?? null, limitMb: space?.limit ?? null },
    });
  });
}
