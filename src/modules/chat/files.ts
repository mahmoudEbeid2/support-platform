import type { ReadableStream } from "node:stream/web";
import { and, eq, isNull, lt } from "drizzle-orm";
import { db } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { MAX_FILE_MB, MAX_FILES } from "@/core/files/limits";
import { removeFile, saveFile } from "@/core/files/store";
import { can, type CurrentUser } from "@/core/permissions/can";
import { messageScope } from "./access";
import { chatAttachments, chatMessages } from "./schema";

/** Uploads of one person that aren't sent yet. More would only fill the disk. */
const MAX_WAITING = MAX_FILES * 3;

/** Saves a file while its message is still being written. */
export async function uploadChatFile(user: CurrentUser, name: string, body: ReadableStream) {
  if (!can(user, "chat.write")) throw new ForbiddenError();
  if ((await db.$count(chatAttachments, and(eq(chatAttachments.uploadedBy, user.id), isNull(chatAttachments.messageId)))) >= MAX_WAITING) throw new UserError("You have too many files that were never sent. Try again tomorrow.");
  const file = await saveFile({ workspaceId: user.workspace.id, name, body, maxMb: MAX_FILE_MB });
  try {
    const [row] = await db.insert(chatAttachments).values({ workspaceId: user.workspace.id, fileName: file.name, mime: file.mime, size: file.size, storageKey: file.key, uploadedBy: user.id }).returning();
    return { id: row!.id, fileName: file.name, mime: file.mime as string, size: file.size };
  } catch (err) {
    await removeFile(file.key);
    throw err;
  }
}

/** Null when it isn't there or this person may not see it. Before it is sent, only the one who uploaded it can. */
export async function getChatFile(user: CurrentUser, id: string) {
  const [file] = await db.select().from(chatAttachments).where(and(eq(chatAttachments.id, id), eq(chatAttachments.workspaceId, user.workspace.id)));
  if (!file) return null;
  if (!file.messageId) return file.uploadedBy === user.id ? file : null;
  const [seen] = await db.select({ id: chatMessages.id }).from(chatMessages).where(and(eq(chatMessages.id, file.messageId), messageScope(user), isNull(chatMessages.deletedAt)));
  return seen ? file : null;
}

/** Files that were uploaded for a message nobody sent. */
export async function cleanupChatFiles(workspaceId: string, now = new Date()) {
  const old = await db.delete(chatAttachments).where(and(eq(chatAttachments.workspaceId, workspaceId), isNull(chatAttachments.messageId), lt(chatAttachments.createdAt, new Date(now.getTime() - 86_400_000)))).returning({ key: chatAttachments.storageKey });
  for (const { key } of old) await removeFile(key);
  return { processed: old.length, errors: [] };
}
