import { randomBytes } from "node:crypto";
import { readdirSync, rmSync } from "node:fs";
import { eq } from "drizzle-orm";
import sharp from "sharp";
import { afterAll, describe, expect, it } from "vitest";
import { db } from "@/core/db/client";
import { fileResponse } from "@/core/files/response";
import { cleanFileName, removeFile } from "@/core/files/store";
import type { CurrentUser } from "@/core/permissions/can";
import { roles } from "@/core/permissions/schema";
import { siteAccess } from "@/core/sites/schema";
import { cleanupUploads, getFile, uploadFile } from "@/modules/tickets/files";
import { ticketAttachments, ticketComments } from "@/modules/tickets/schema";
import { createTicket, deleteComment, getTicket, replyToTicket } from "@/modules/tickets/service";
import { addSite, reload, setupWorkspace, unique } from "./helpers";

const folder = process.env.UPLOADS_DIR!;
afterAll(() => rmSync(folder, { recursive: true, force: true }));
const onDisk = () => (readdirSync(folder, { recursive: true, withFileTypes: true })).filter((f) => f.isFile()).length;

/** Only the list at the end, which is all we read. */
function zip(names: string[]) {
  const entries = names.map((n) => {
    const head = Buffer.alloc(46);
    head.writeUInt32LE(0x02014b50, 0);
    head.writeUInt16LE(n.length, 28);
    return Buffer.concat([head, Buffer.from(n)]);
  });
  const start = Buffer.from([0x50, 0x4b, 3, 4, 0, 0]);
  const list = Buffer.concat(entries);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt32LE(list.length, 12);
  end.writeUInt32LE(start.length, 16);
  return Buffer.concat([start, list, end]);
}
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), randomBytes(200)]);
const mp4 = (brand: string) => Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from(`ftyp${brand}`), Buffer.alloc(40)]);
const old = (part: string) => Buffer.concat([Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]), Buffer.alloc(100), Buffer.from(part, "utf16le"), Buffer.alloc(100)]);
const TYPES = "[Content_Types].xml";

const upload = (u: CurrentUser, name: string, data: Buffer) => uploadFile(u, name, new Blob([new Uint8Array(data)]).stream() as never);

describe("what can be uploaded", () => {
  it.each([
    ["a.png", PNG, "image/png"],
    ["photo.JPG", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0]), "image/jpeg"],
    // Phones and browsers often get the kind of picture wrong.
    ["a.jpg", PNG, "image/png"],
    ["a.gif", Buffer.from("GIF89a0000"), "image/gif"],
    ["a.webp", Buffer.from("RIFF0000WEBPVP8 "), "image/webp"],
    ["a.pdf", Buffer.from("%PDF-1.7\n"), "application/pdf"],
    ["a.docx", zip([TYPES, "word/document.xml"]), "application/vnd.openxmlformats-officedocument.wordprocessingml.document"],
    ["a.xlsx", zip([TYPES, "xl/workbook.xml"]), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"],
    ["a.pptx", zip([TYPES, "ppt/presentation.xml"]), "application/vnd.openxmlformats-officedocument.presentationml.presentation"],
    ["a.doc", old("WordDocument"), "application/msword"],
    ["a.xls", old("Workbook"), "application/vnd.ms-excel"],
    ["a.zip", zip(["index.html"]), "application/zip"],
    ["a.mp4", mp4("isom"), "video/mp4"],
    ["a.mov", mp4("qt  "), "video/quicktime"],
    ["a.webm", Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.from("....webm....")]), "video/webm"],
  ])("%s", async (name, data, mime) => {
    const { owner } = await setupWorkspace();
    expect(await upload(owner.ctx, name, data)).toMatchObject({ fileName: name, mime, size: data.length });
  });

  it.each([
    ["a program with the name of a picture", "a.png", Buffer.from("MZ\x90\0\x03")],
    ["a page with the name of a picture", "a.png", Buffer.from("<html><script>alert(1)</script>")],
    ["a picture with the name of a program", "a.exe", PNG],
    ["a picture with the name of a page", "a.html", PNG],
    ["no extension", "a", PNG],
    ["SVG, which can run scripts", "a.svg", Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>")],
    ["Word with macros", "a.docx", zip([TYPES, "word/document.xml", "word/vbaProject.bin"])],
    ["a zip that says it is Word", "a.docx", zip(["virus.exe"])],
    ["a broken zip", "a.zip", Buffer.from([0x50, 0x4b, 3, 4, 1, 2, 3])],
    ["sound", "a.mp4", mp4("M4A ")],
    ["an installer in the old Office format", "a.doc", old("MsiFile")],
    ["nothing", "a.png", Buffer.alloc(0)],
  ])("not %s", async (_, name, data) => {
    const { owner } = await setupWorkspace();
    await expect(upload(owner.ctx, name, data)).rejects.toThrow(data.length ? "can't be added" : "is empty");
  });

  it("20 MB and not a byte more, and nothing is left on the disk", async () => {
    const { owner } = await setupWorkspace();
    const before = onDisk();
    const big = Buffer.concat([PNG, Buffer.alloc(20 * 1024 * 1024 - PNG.length)]);
    expect((await upload(owner.ctx, "big.png", big)).size).toBe(20 * 1024 * 1024);
    await expect(upload(owner.ctx, "big.png", Buffer.concat([big, Buffer.alloc(1)]))).rejects.toThrow("larger than 20 MB");
    expect(onDisk()).toBe(before + 1);
  });

  it("names lose folders and signs that hide the real extension", () => {
    expect(cleanFileName("../../etc/passwd")).toBe("passwd");
    expect(cleanFileName("C:\\x\\a\u202egnp.exe\r\n")).toBe("agnp.exe");
    expect(cleanFileName("تصميم \"جديد\".png")).toBe("تصميم جديد.png");
    expect(cleanFileName(`${"a".repeat(300)}.png`)).toHaveLength(124);
    expect(cleanFileName(".png")).toBe("file.png");
  });
});

describe("who can open a file", () => {
  async function setup() {
    const ws = await setupWorkspace();
    await db.update(roles).set({ siteScope: "assigned" }).where(eq(roles.id, (await ws.role("designer")).id));
    const site = await addSite(ws.owner.ctx, `${unique("files")}.com`);
    const designer = async (siteId?: string) => {
      const { ctx } = await ws.add("designer");
      if (siteId) await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId, userId: ctx.id });
      return reload(ctx);
    };
    return { ws, owner: ws.owner.ctx, site, inside: await designer(site.id), outside: await designer() };
  }

  it("before it is sent only the one who uploaded it, then everyone who reads the ticket", async () => {
    const { ws, owner, site, inside, outside } = await setup();
    const file = await upload(inside, "a.png", PNG);
    expect(await getFile(inside, file.id)).not.toBeNull();
    expect(await getFile(owner, file.id)).toBeNull();
    // Nobody can send someone else's file.
    const make = (u: CurrentUser) => createTicket(u, { siteId: site.id, type: "design", title: "T", files: [file.id] });
    await expect(make(owner)).rejects.toThrow("not there any more");
    const t = await make(inside);
    await expect(make(inside)).rejects.toThrow("not there any more");
    expect((await getTicket(owner, t.number)).files).toMatchObject([{ id: file.id, fileName: "a.png" }]);
    expect(await getFile(owner, file.id)).not.toBeNull();
    expect(await getFile(outside, file.id)).toBeNull();
    expect(await getFile((await ws.add("client")).ctx, file.id)).toBeNull();
    expect(await getFile((await setupWorkspace()).owner.ctx, file.id)).toBeNull();

    // On an internal reply.
    const second = await upload(owner, "b.png", PNG);
    await replyToTicket(owner, t.number, { files: [second.id] });
    await db.update(ticketComments).set({ internal: true }).where(eq(ticketComments.ticketId, t.id));
    expect(await getFile(inside, second.id)).not.toBeNull();
    const without = { ...inside, permissions: new Set([...inside.permissions].filter((p) => p !== "core.sites.internal")) };
    expect(await getFile(without, second.id)).toBeNull();
  });

  it("clients can't upload", async () => {
    const { ws } = await setup();
    await expect(upload((await ws.add("client")).ctx, "a.png", PNG)).rejects.toThrow("permission");
  });

  it("deleting a reply deletes its files, and the cleanup takes the ones that were never sent", async () => {
    const { ws, owner } = await setup();
    const t = await createTicket(owner, { siteId: null, type: "other", title: "T" });
    const file = await upload(owner, "a.png", PNG);
    await replyToTicket(owner, t.number, { files: [file.id] });
    const [c] = await db.select().from(ticketComments).where(eq(ticketComments.ticketId, t.id));
    const before = onDisk();
    await deleteComment(owner, t.number, c!.id);
    expect(onDisk()).toBe(before - 1);
    expect(await getFile(owner, file.id)).toBeNull();

    const [waiting, fresh] = [await upload(owner, "a.png", PNG), await upload(owner, "b.png", PNG)];
    await db.update(ticketAttachments).set({ createdAt: new Date(Date.now() - 25 * 3_600_000) }).where(eq(ticketAttachments.id, waiting.id));
    expect(await cleanupUploads(ws.workspace.id)).toMatchObject({ processed: 1 });
    expect(await getFile(owner, waiting.id)).toBeNull();
    expect(await getFile(owner, fresh.id)).not.toBeNull();
    expect(onDisk()).toBe(before);
  });

  it("a picture has a small copy, which goes away with it", async () => {
    const { owner } = await setup();
    const big = await sharp({ create: { width: 2000, height: 1000, channels: 3, background: "red" } }).png().toBuffer();
    const show = async (name: string, data: Buffer) => {
      const f = (await getFile(owner, (await upload(owner, name, data)).id))!;
      return { key: f.storageKey, res: await fileResponse(new Request("https://support.test/f?thumb"), { key: f.storageKey, name: f.fileName, mime: f.mime, size: f.size }) };
    };
    const before = onDisk();
    const { key, res } = await show("big.png", big);
    expect(res.headers.get("content-type")).toBe("image/webp");
    expect(await sharp(Buffer.from(await res.arrayBuffer())).metadata()).toMatchObject({ width: 480, height: 240 });
    expect(onDisk()).toBe(before + 2);
    await removeFile(key);
    expect(onDisk()).toBe(before);
    // A broken one is shown as it is.
    expect((await show("a.png", PNG)).res.headers.get("content-type")).toBe("image/png");
  });

  it("pictures open, the rest is saved, and nothing in a file can run", async () => {
    const { owner } = await setup();
    const answer = async (name: string, data: Buffer, headers = {}) => {
      const f = (await getFile(owner, (await upload(owner, name, data)).id))!;
      return fileResponse(new Request("https://support.test/f", { headers }), { key: f.storageKey, name: f.fileName, mime: f.mime, size: f.size });
    };
    const image = await answer("صورة \"1\".png", PNG);
    expect(image.headers.get("content-disposition")).toMatch(/^inline; filename="____ 1.png"; filename\*=UTF-8''%D8/);
    expect(image.headers.get("content-security-policy")).toContain("sandbox");
    expect(image.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await image.arrayBuffer()).equals(PNG)).toBe(true);
    expect((await answer("a.pdf", Buffer.from("%PDF-1"))).headers.get("content-disposition")).toMatch(/^attachment/);
    const part = await answer("a.mp4", mp4("isom"), { range: "bytes=4-7" });
    expect([part.status, part.headers.get("content-range"), await part.text()]).toEqual([206, "bytes 4-7/52", "ftyp"]);
    expect((await answer("a.mp4", mp4("isom"), { range: "bytes=99-" })).status).toBe(416);
  });
});
