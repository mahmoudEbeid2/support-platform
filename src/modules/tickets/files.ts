import { and, eq, isNull, lt, sql } from "drizzle-orm";
import type { ReadableStream } from "node:stream/web";
import { db } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { MAX_FILE_MB, MAX_FILES } from "@/core/files/limits";
import { copyFile, removeFile, saveFile } from "@/core/files/store";
import { can, type CurrentUser } from "@/core/permissions/can";
import { findTicket } from "./access";
import { ticketAttachments, ticketComments, tickets } from "./schema";

/** Uploads of one person that aren't sent yet. More would only fill the disk. */
const MAX_WAITING = MAX_FILES * 3;

/** Saves a file while its message is still being written. Sending the message gives it its place. */
export async function uploadFile(user: CurrentUser, name: string, body: ReadableStream) {
  return place(user, () => saveFile({ workspaceId: user.workspace.id, name, body, maxMb: MAX_FILE_MB }));
}

/** For a ticket that is made from something else: a copy of its file. The caller has checked that this person may see it. */
export const copyToTicket = (user: CurrentUser, f: { storageKey: string; fileName: string; mime: string; size: number }) =>
  place(user, async () => ({ key: await copyFile(user.workspace.id, f.storageKey), name: f.fileName, mime: f.mime, size: f.size }));

async function place(user: CurrentUser, save: () => Promise<{ key: string; name: string; mime: string; size: number }>) {
  if (!can(user, "tickets.create") && !can(user, "tickets.reply")) throw new ForbiddenError();
  const [waiting] = await db.select({ n: sql<number>`count(*)::int` }).from(ticketAttachments).where(and(eq(ticketAttachments.uploadedBy, user.id), isNull(ticketAttachments.ticketId)));
  if (waiting!.n >= MAX_WAITING) throw new UserError("You have too many files that were never sent. Try again tomorrow.");
  const file = await save();
  try {
    const [row] = await db
      .insert(ticketAttachments)
      .values({ workspaceId: user.workspace.id, fileName: file.name, mime: file.mime, size: file.size, storageKey: file.key, uploadedBy: user.id })
      .returning();
    return { id: row!.id, fileName: file.name, mime: file.mime, size: file.size };
  } catch (err) {
    await removeFile(file.key);
    throw err;
  }
}
export type UploadedFile = Awaited<ReturnType<typeof uploadFile>>;

/** Null when it isn't there or this person may not see it. Before it is sent, only the one who uploaded it can. */
export async function getFile(user: CurrentUser, id: string) {
  const [row] = await db
    .select({ file: ticketAttachments, number: tickets.number, siteId: tickets.siteId, internal: ticketComments.internal })
    .from(ticketAttachments)
    .leftJoin(tickets, eq(tickets.id, ticketAttachments.ticketId))
    .leftJoin(ticketComments, eq(ticketComments.id, ticketAttachments.commentId))
    .where(and(eq(ticketAttachments.id, id), eq(ticketAttachments.workspaceId, user.workspace.id)));
  if (!row) return null;
  if (row.number === null) return row.file.uploadedBy === user.id ? row.file : null;
  if (row.internal && row.siteId && !can(user, "core.sites.internal", { siteId: row.siteId })) return null;
  return findTicket(db, user, row.number).then(() => row.file, (err) => {
    if (err instanceof UserError) return null;
    throw err;
  });
}

/** Files that were uploaded for a message nobody sent. */
export async function cleanupUploads(workspaceId: string, now = new Date()) {
  const old = await db
    .delete(ticketAttachments)
    .where(and(eq(ticketAttachments.workspaceId, workspaceId), isNull(ticketAttachments.ticketId), lt(ticketAttachments.createdAt, new Date(now.getTime() - 86_400_000))))
    .returning({ key: ticketAttachments.storageKey });
  for (const { key } of old) await removeFile(key);
  return { processed: old.length, errors: [] };
}
