import type { Readable } from "node:stream";
import { and, eq } from "drizzle-orm";
import type { ImapFlow } from "imapflow";
import { logUserAction } from "@/core/activity/service";
import { limitTo } from "@/core/auth/rate-limit";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import type { CurrentUser } from "@/core/permissions/can";
import { logVault } from "../audit";
import { cleanupRuns, mailboxCleanups, type siteMailboxes } from "../schema";
import { assertUsable, openFolder, openMail, pack, serverKey, unpack, type MailDeps } from "./find";
import { asMbox, zipOf } from "./mbox";
import { assertMine, assertReady, copying, findCleanup, mailProblem, need } from "./service";
import { mailboxesText } from "./many";
import { takeCopies } from "./runs";
import { messagesText, READY_MINUTES, sizeText, type FoundFolder } from "./words";

const c = mailboxCleanups;
/** Above this, a message is read in pieces. */
const WHOLE = 1024 * 1024;
const GROUP = 50;
/** The person's line can be slower than the mail server's. */
const IDLE_MS = 15 * 60_000;
const BEAT_MS = 20_000;

/** One folder as mbox. Folders are only opened to read, so nothing is marked as read. */
async function* folderMbox(client: ImapFlow, folder: FoundFolder, uids: number[], beat: () => Promise<void>): AsyncGenerator<Buffer> {
  const opened = await openFolder(client, folder.path, true);
  if (String(opened.uidValidity) !== folder.uidValidity) throw new UserError("The folder changed since the preview.");
  for (let i = 0; i < uids.length; i += GROUP) {
    const sizes: { uid: number; size: number; from: string; at: Date }[] = [];
    for await (const m of client.fetch(pack(uids.slice(i, i + GROUP)), { uid: true, size: true, internalDate: true, envelope: true }, { uid: true })) {
      sizes.push({ uid: m.uid, size: m.size ?? 0, from: m.envelope?.from?.[0]?.address ?? "", at: m.internalDate ? new Date(m.internalDate) : new Date(0) });
    }
    for (const m of sizes) {
      await beat();
      const body = m.size > WHOLE ? (await client.download(String(m.uid), undefined, { uid: true, chunkSize: WHOLE })).content : await client.fetchOne(String(m.uid), { source: true }, { uid: true }).then((r) => (r && r.source ? [r.source] : null));
      assertUsable(client);
      // Someone deleted it in the meantime.
      if (!body) continue;
      yield* asMbox(m.from, m.at, body);
    }
  }
  assertUsable(client);
}

/** The messages of a preview as a zip with one .mbox for each folder. It goes straight from the mail server to the person, and nothing of it is kept here. */
export async function copyOf(user: CurrentUser, id: string, confirm: { confirmed: boolean }, deps?: MailDeps): Promise<{ name: string; stream: Readable }> {
  const { row, box } = await findCleanup(db, user, id);
  need(confirm);
  assertMine(user, row);
  assertReady(row);
  if (!row.found.folders.length) throw new UserError("There is nothing to download.");
  if (row.server !== serverKey(box)) throw new UserError("The login of this mailbox was changed since the preview. Make a new one.");
  await limitTo([{ key: `cleanup:copy:${user.id}`, max: 6, minutes: 10 }], "Too many downloads at once. Wait some minutes and try again.");
  const { found, uids } = row;
  await db.transaction(async (tx) => {
    const [now] = await tx.select().from(c).where(eq(c.id, id)).for("update");
    if (!now || copying(now)) throw new UserError("It is being downloaded already.");
    assertReady(now);
    await tx.update(c).set({ copyState: "running", copyAt: new Date() }).where(eq(c.id, id));
    const [messages, bytes] = [found.folders.reduce((n, f) => n + f.messages, 0), found.folders.reduce((n, f) => n + f.bytes, 0)];
    const detail = `${messagesText(messages)}, ${sizeText(bytes)} (${row.what})`;
    await logUserAction(tx, user, { action: "mailbox.export", target: { type: "mailbox", id: box.id, name: box.address }, data: { what: detail } });
    await logVault(tx, user, "export", { type: "mailbox", id: box.id, name: box.address }, detail);
  });
  return { name: `${box.address.replace(/[^a-z0-9@._-]/gi, "_")}-${new Date().toISOString().slice(0, 10)}.zip`, stream: await stream(id, box, found.folders, uids, deps) };
}

async function stream(id: string, box: typeof siteMailboxes.$inferSelect, folders: FoundFolder[], uids: Record<string, string>, deps?: MailDeps): Promise<Readable> {
  let over = false;
  const end = async (copyState: "done" | "failed") => {
    if (over) return;
    over = true;
    await db.update(c).set({ copyState, copyAt: new Date() }).where(and(eq(c.id, id), eq(c.copyState, "running"))).catch((err: Error) => console.error("[cleanup] copy:", err.message));
  };
  let client: ImapFlow;
  try {
    client = await openMail(box, deps, IDLE_MS);
  } catch (err) {
    await end("failed");
    throw new UserError(mailProblem(err, box).text);
  }
  // It is still wanted, and the preview doesn't get too old while it runs.
  let last = Date.now();
  const beat = async () => {
    if (Date.now() - last < BEAT_MS) return;
    last = Date.now();
    await db.update(c).set({ copyAt: new Date(), expiresAt: new Date(Date.now() + READY_MINUTES * 60_000) }).where(and(eq(c.id, id), eq(c.state, "ready")));
  };
  const out = zipOf(folders.map((f) => ({ name: f.name, bytes: f.bytes, data: () => folderMbox(client, f, unpack(uids[f.path] ?? ""), beat) })), () => void end("failed"));
  // Waiting for a slow line is fine too, as long as they are there.
  const timer = setInterval(() => void beat().catch(() => undefined), BEAT_MS);
  out.on("close", () => {
    clearInterval(timer);
    client.close();
    void end(out.readableEnded ? "done" : "failed");
  });
  return out;
}

/** All mailboxes of a preview of many, each one as one .mbox. They are read one after the other while it downloads. */
export async function copiesOf(user: CurrentUser, runId: string, confirm: { confirmed: boolean }, deps?: MailDeps): Promise<{ name: string; stream: Readable }> {
  need(confirm);
  await limitTo([{ key: `cleanup:copy:${user.id}`, max: 6, minutes: 10 }], "Too many downloads at once. Wait some minutes and try again.");
  const { run, list } = await takeCopies(user, runId, confirm);
  const r = cleanupRuns;
  const size = (folders: FoundFolder[]) => [folders.reduce((n, f) => n + f.messages, 0), folders.reduce((n, f) => n + f.bytes, 0)] as const;
  await db.transaction(async (tx) => {
    const [messages, bytes] = size(list.flatMap((x) => x.row.found!.folders));
    await logUserAction(tx, user, { action: "mailbox.run_export", target: { type: "cleanup_run", id: runId, name: mailboxesText(list.length) }, data: { what: `${messagesText(messages)}, ${sizeText(bytes)} (${run.what})` } });
    for (const { row, box } of list) {
      const [n, b] = size(row.found!.folders);
      await logVault(tx, user, "export", { type: "mailbox", id: box.id, name: box.address }, `${messagesText(n)}, ${sizeText(b)} (${run.what})`);
    }
  });
  let over = false;
  const end = async (copyState: "done" | "failed") => {
    if (over) return;
    over = true;
    await db.update(r).set({ copyState, copyAt: new Date() }).where(and(eq(r.id, runId), eq(r.copyState, "running"))).catch((err: Error) => console.error("[cleanup] copies:", err.message));
  };
  let last = Date.now();
  const beat = async () => {
    if (Date.now() - last < BEAT_MS) return;
    last = Date.now();
    const expiresAt = new Date(Date.now() + READY_MINUTES * 60_000);
    await db.update(r).set({ copyAt: new Date(), expiresAt }).where(and(eq(r.id, runId), eq(r.state, "ready")));
    await db.update(c).set({ expiresAt }).where(and(eq(c.runId, runId), eq(c.state, "ready")));
  };
  const open = new Set<ImapFlow>();
  async function* all({ row, box }: (typeof list)[number]): AsyncGenerator<Buffer> {
    const client = await openMail(box, deps, IDLE_MS);
    open.add(client);
    // They may have stopped it while we were signing in.
    if (over) client.close();
    try {
      for (const f of row.found!.folders) yield* folderMbox(client, f, unpack(row.uids![f.path] ?? ""), beat);
    } finally {
      open.delete(client);
      client.close();
    }
  }
  const out = zipOf(list.map((x) => ({ name: x.box.address, bytes: size(x.row.found!.folders)[1], data: () => all(x) })), () => void end("failed"));
  const timer = setInterval(() => void beat().catch(() => undefined), BEAT_MS);
  out.on("close", () => {
    clearInterval(timer);
    void end(out.readableEnded ? "done" : "failed");
    for (const client of open) client.close();
  });
  return { name: `mailboxes-${new Date().toISOString().slice(0, 10)}.zip`, stream: out };
}
