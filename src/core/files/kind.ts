import { open, type FileHandle } from "node:fs/promises";

/** What we accept, by what is inside the file. The name must fit that too, so `virus.exe` stays out even with a picture in it. */
const KINDS = {
  "image/png": ["png", "jpg", "jpeg", "gif", "webp"],
  "image/jpeg": ["jpg", "jpeg", "png", "gif", "webp"],
  "image/gif": ["gif", "png", "jpg", "jpeg", "webp"],
  "image/webp": ["webp", "png", "jpg", "jpeg", "gif"],
  "application/pdf": ["pdf"],
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ["docx"],
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": ["xlsx"],
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": ["pptx"],
  "application/msword": ["doc"],
  "application/vnd.ms-excel": ["xls"],
  "application/vnd.ms-powerpoint": ["ppt"],
  "application/zip": ["zip"],
  "video/mp4": ["mp4", "mov"],
  "video/quicktime": ["mov", "mp4"],
  "video/webm": ["webm"],
} as const satisfies Record<string, readonly string[]>;
export type FileKind = keyof typeof KINDS;

const read = async (f: FileHandle, at: number, length: number) => {
  const { buffer, bytesRead } = await f.read(Buffer.alloc(length), 0, length, at);
  return buffer.subarray(0, bytesRead);
};

/** The names in a zip, from the list at its end. Null when that list is broken. */
async function zipNames(f: FileHandle, size: number): Promise<string[] | null> {
  // The end record is 22 bytes, with a comment of at most 64 KB after it.
  const tail = await read(f, Math.max(0, size - 65_557), Math.min(size, 65_557));
  const end = tail.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
  if (end < 0 || end + 22 > tail.length) return null;
  const [length, start] = [tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16)];
  if (start + length > size) return null;
  const list = await read(f, start, length);
  const names: string[] = [];
  for (let at = 0; at + 46 <= list.length && list.readUInt32LE(at) === 0x02014b50; ) {
    const n = list.readUInt16LE(at + 28);
    names.push(list.toString("utf8", at + 46, at + 46 + n));
    at += 46 + n + list.readUInt16LE(at + 30) + list.readUInt16LE(at + 32);
  }
  return names;
}

const OFFICE = [["word/", "wordprocessingml.document"], ["xl/", "spreadsheetml.sheet"], ["ppt/", "presentationml.presentation"]] as const;
/** The old Office files are small file systems. These are the names of the main part inside, in UTF-16. */
const OLD_OFFICE = [["WordDocument", "application/msword"], ["PowerPoint Document", "application/vnd.ms-powerpoint"], ["Workbook", "application/vnd.ms-excel"], ["Book", "application/vnd.ms-excel"]] as const;

async function detect(path: string): Promise<FileKind | null> {
  const f = await open(path);
  try {
    const { size } = await f.stat();
    const head = await read(f, 0, 64);
    const starts = (...bytes: number[]) => head.subarray(0, bytes.length).equals(Buffer.from(bytes));
    const text = (at: number, length: number) => head.toString("latin1", at, at + length);
    if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
    if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
    if (/^GIF8[79]a/.test(text(0, 6))) return "image/gif";
    if (text(0, 4) === "RIFF" && text(8, 4) === "WEBP") return "image/webp";
    if (text(0, 5) === "%PDF-") return "application/pdf";
    if (text(4, 4) === "ftyp") {
      const brand = text(8, 4);
      if (brand === "qt  ") return "video/quicktime";
      // The same box starts sound files (M4A) and iPhone pictures (heic).
      return /^(iso[m2-9]|mp4[12]|avc1|M4V |dash|MSNV|3gp)/.test(brand) ? "video/mp4" : null;
    }
    if (starts(0x1a, 0x45, 0xdf, 0xa3)) return head.includes("webm") ? "video/webm" : null;
    if (starts(0x50, 0x4b, 3, 4)) {
      const names = await zipNames(f, size);
      if (!names) return null;
      const office = names.includes("[Content_Types].xml") && OFFICE.find(([dir]) => names.some((n) => n.startsWith(dir)));
      // Macros can run when the file is opened.
      if (office && names.some((n) => /vbaProject\.bin$/i.test(n))) return null;
      return office ? `application/vnd.openxmlformats-officedocument.${office[1]}` : "application/zip";
    }
    if (starts(0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1)) {
      const all = await read(f, 0, size);
      return OLD_OFFICE.find(([name]) => all.includes(Buffer.from(name, "utf16le")))?.[1] ?? null;
    }
    return null;
  } finally {
    await f.close();
  }
}

/** The real type of a file on disk. Null when we don't accept it, or when its name says something else. */
export async function fileKind(path: string, name: string): Promise<FileKind | null> {
  const kind = await detect(path);
  const extension = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1];
  return kind && extension && (KINDS[kind] as readonly string[]).includes(extension) ? kind : null;
}
