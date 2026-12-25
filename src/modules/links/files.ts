import type { ReadableStream } from "node:stream/web";
import { and, eq, inArray, isNull, lt } from "drizzle-orm";
import { db, type Tx } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { removeFile, saveFile } from "@/core/files/store";
import { can, type CurrentUser } from "@/core/permissions/can";
import { linkScope } from "./access";
import type { FileRole } from "./constants";
import { linkFiles, links } from "./schema";

const MAX_MB = 20;
const MAX_WAITING = 40;

async function store(o: { workspaceId: string; userId: string | null; role: FileRole; name: string; body: ReadableStream; linkId?: string }) {
  const file = await saveFile({ workspaceId: o.workspaceId, name: o.name, body: o.body, maxMb: MAX_MB });
  try {
    if (!file.mime.startsWith("image/")) throw new UserError("Choose a picture.");
    const [row] = await db.insert(linkFiles).values({ workspaceId: o.workspaceId, role: o.role, linkId: o.linkId, fileName: file.name, mime: file.mime, size: file.size, storageKey: file.key, uploadedBy: o.userId }).returning();
    return row!;
  } catch (err) {
    await removeFile(file.key);
    throw err;
  }
}

/** A picture for a dialog that is still open. */
export async function uploadLinkFile(user: CurrentUser, role: FileRole, name: string, body: ReadableStream) {
  if (!can(user, "links.manage")) throw new ForbiddenError();
  if ((await db.$count(linkFiles, and(eq(linkFiles.uploadedBy, user.id), isNull(linkFiles.linkId)))) >= MAX_WAITING) throw new UserError("You have too many pictures that were never saved. Try again tomorrow.");
  const { id, fileName, mime, size } = await store({ workspaceId: user.workspace.id, userId: user.id, role, name, body });
  return { id, fileName, mime, size };
}

export const savePicture = async (workspaceId: string, userId: string | null, webp: Buffer, linkId?: string) =>
  (await store({ workspaceId, userId, role: "thumb", name: "preview.webp", body: new Blob([new Uint8Array(webp)]).stream() as ReadableStream, linkId })).id;

/** Gives pictures of this person their place. */
export async function placeFiles(tx: Tx, user: CurrentUser, linkId: string, versionId: string | null, files: Partial<Record<FileRole, string | null>>) {
  for (const [role, id] of Object.entries(files) as [FileRole, string | null][]) {
    if (!id) continue;
    const done = await tx.update(linkFiles).set({ linkId, versionId: role === "thumb" ? null : versionId }).where(and(eq(linkFiles.id, id), eq(linkFiles.role, role), eq(linkFiles.uploadedBy, user.id), isNull(linkFiles.linkId))).returning({ id: linkFiles.id });
    if (!done.length) throw new UserError("One of the pictures is not there any more. Add it again.");
  }
}

/** Takes the old preview away. Its file is removed after the database agreed. */
export async function dropOldThumbs(tx: Tx, linkId: string, keep: string) {
  const old = (await tx.select({ id: linkFiles.id, key: linkFiles.storageKey }).from(linkFiles).where(and(eq(linkFiles.linkId, linkId), eq(linkFiles.role, "thumb")))).filter((f) => f.id !== keep);
  if (old.length) await tx.delete(linkFiles).where(inArray(linkFiles.id, old.map((f) => f.id)));
  return old.map((f) => f.key);
}

/** Null when it isn't there or this person may not see it. */
export async function getLinkFile(user: CurrentUser, id: string) {
  const [file] = await db.select().from(linkFiles).where(and(eq(linkFiles.id, id), eq(linkFiles.workspaceId, user.workspace.id)));
  if (!file) return null;
  if (!file.linkId) return file.uploadedBy === user.id ? file : null;
  return (await db.$count(links, and(eq(links.id, file.linkId), linkScope(user)))) ? file : null;
}

/** Pictures of a dialog that was closed without saving. */
export async function cleanupLinkFiles(workspaceId: string, now = new Date()) {
  const old = await db.delete(linkFiles).where(and(eq(linkFiles.workspaceId, workspaceId), isNull(linkFiles.linkId), lt(linkFiles.createdAt, new Date(now.getTime() - 86_400_000)))).returning({ key: linkFiles.storageKey });
  for (const { key } of old) await removeFile(key);
  return { processed: old.length, errors: [] };
}
