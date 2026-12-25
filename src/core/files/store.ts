import { randomUUID } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile as copy, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import { UserError } from "@/core/errors";
import { fileKind, type FileKind } from "./kind";

// `turbopackIgnore`: otherwise the build copies the whole project next to the server, for files that only exist later.

/** The Docker volume `uploads` in production. */
const root = () => process.env.UPLOADS_DIR || join(/* turbopackIgnore: true */ process.cwd(), "uploads");
const KEY = /^[\da-f-]{36}\/\d{4}-\d{2}\/[\da-f-]{36}$/;
const pathOf = (key: string) => {
  if (!KEY.test(key)) throw new Error("Not a storage key");
  return join(/* turbopackIgnore: true */ root(), key);
};

export const cleanFileName = (name: string) => {
  // Control characters and the marks that turn text around break headers and hide the real extension.
  const clean = name.normalize("NFC").replace(/^.*[\\/]/, "").replace(/[\u0000-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069"<>|:*?]/g, "").trim();
  const [, base = "file", ext = ""] = clean.match(/^(.*?)(\.[^.]{1,10})?$/) ?? [];
  return `${base.slice(0, 120) || "file"}${ext}`;
};

/** Writes an upload to disk piece by piece, so a large one never sits in memory, and checks what it really is. */
export async function saveFile(o: { workspaceId: string; name: string; body: ReadableStream; maxMb: number }): Promise<{ key: string; name: string; size: number; mime: FileKind }> {
  const name = cleanFileName(o.name);
  const key = `${o.workspaceId}/${new Date().toISOString().slice(0, 7)}/${randomUUID()}`;
  const path = pathOf(key);
  // Under another name until it is complete and checked.
  const part = `${path}.part`;
  await mkdir(dirname(path), { recursive: true });
  let size = 0;
  const count = new Transform({
    transform(chunk: Buffer, _, next) {
      size += chunk.length;
      next(size > o.maxMb * 1024 * 1024 ? new UserError(`"${name}" is larger than ${o.maxMb} MB.`) : null, chunk);
    },
  });
  try {
    await pipeline(Readable.fromWeb(o.body), count, createWriteStream(part, { flags: "wx" }));
    if (!size) throw new UserError(`"${name}" is empty.`);
    const mime = await fileKind(part, name);
    if (!mime) throw new UserError(`"${name}" can't be added. Use an image, a PDF, an Office file without macros, a zip or a short video.`);
    await rename(part, path);
    return { key, name, size, mime };
  } catch (err) {
    await rm(part, { force: true });
    throw err;
  }
}

/** Null when it isn't there. `end` is the last byte, not the one after it. */
export async function readFileStream(key: string, range?: { start: number; end: number }) {
  const path = pathOf(key);
  if (!(await stat(/* turbopackIgnore: true */ path).catch(() => null))) return null;
  return Readable.toWeb(createReadStream(/* turbopackIgnore: true */ path, range)) as unknown as BodyInit;
}

/** A second file with the same content, so each can be deleted by itself. */
export async function copyFile(workspaceId: string, from: string) {
  const key = `${workspaceId}/${new Date().toISOString().slice(0, 7)}/${randomUUID()}`;
  await mkdir(dirname(pathOf(key)), { recursive: true });
  await copy(/* turbopackIgnore: true */ pathOf(from), pathOf(key));
  return key;
}

export async function removeFile(key: string) {
  await rm(pathOf(key), { force: true });
  await rm(`${pathOf(key)}.thumb`, { force: true });
}

/** Larger ones would need too much memory, so they are shown as they are. */
const MAX_PIXELS = 50_000_000;

/** A small WebP of a picture. Made the first time someone asks for it. Null when it can't be made. */
export async function thumbnail(key: string): Promise<Buffer | null> {
  const path = `${pathOf(key)}.thumb`;
  const saved = await readFile(/* turbopackIgnore: true */ path).catch(() => null);
  if (saved) return saved;
  try {
    const { default: sharp } = await import("sharp");
    const small = await sharp(pathOf(key), { limitInputPixels: MAX_PIXELS }).rotate().resize(480, 480, { fit: "inside", withoutEnlargement: true }).webp({ quality: 78 }).toBuffer();
    // Two people can ask at the same time, so each one writes its own file first.
    const part = `${path}.${randomUUID()}.part`;
    await writeFile(/* turbopackIgnore: true */ part, small);
    await rename(part, path);
    return small;
  } catch {
    return null;
  }
}
