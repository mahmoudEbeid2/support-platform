import { inflateRawSync } from "node:zlib";
import { and, eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { renderEvent } from "@/core/events/service";
import { inboxItems } from "@/core/inbox/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { rolePermissions } from "@/core/permissions/schema";
import { listVaultEvents } from "@/modules/vault/audit";
import { copyOf } from "@/modules/vault/cleanup/copy";
import { filterOf, pack, unpack } from "@/modules/vault/cleanup/find";
import { readFolders, trashOf } from "@/modules/vault/cleanup/folders";
import { asMbox } from "@/modules/vault/cleanup/mbox";
import { cancelCleanup, cleanupFolders, getCleanup, lastCleanups, rulesInput, startCleanup, startPreview } from "@/modules/vault/cleanup/service";
import { runCleanups, runPreviews, type WorkDeps } from "@/modules/vault/cleanup/work";
import { rulesText, type CleanupMode, type CleanupRules } from "@/modules/vault/cleanup/words";
import { setItemAccess } from "@/modules/vault/items";
import { addMailboxes, listMailboxes, setMailboxArchived } from "@/modules/vault/mailboxes";
import { mailboxCleanups, siteMailboxes } from "@/modules/vault/schema";
import { addSite, reload, setupWorkspace } from "./helpers";
import { imapBox, type ImapBox, type Mail } from "./imap-box";
import type { MailServer } from "./mail-servers";

const PASSWORD = "fake-mail-pass-1";
const MB = 1024 * 1024;
const yes = { confirmed: true };
const rules = (r: Partial<CleanupRules> = {}): CleanupRules => ({ emptySpam: false, emptyTrash: false, olderMonths: null, before: null, largerMb: null, attachments: false, from: "", subject: "", folders: [], skipFlagged: true, ...r });

describe("finding the folders", () => {
  const f = (path: string, o: { use?: string; flags?: string[]; by?: "extension" | "name"; sep?: string } = {}) => {
    const parts = path.split(o.sep ?? "/");
    return { path, name: parts.at(-1)!, parent: parts.slice(0, -1), flags: new Set(o.flags ?? []), specialUse: o.use, specialUseSource: o.use ? (o.by ?? ("extension" as const)) : undefined };
  };
  const roles = (list: ReturnType<typeof f>[]) => Object.fromEntries(readFolders(list).map((x) => [x.path, x.role]));

  it("goes by what the server says, and by the names otherwise", () => {
    expect(roles([f("INBOX"), f("Bulk", { use: "\\Junk" }), f("Old stuff", { use: "\\Trash" }), f("Sent", { use: "\\Sent" })])).toEqual({ INBOX: "inbox", Bulk: "junk", "Old stuff": "trash", Sent: "sent" });
    expect(roles(["INBOX", "INBOX.Junk", "INBOX.spam", "INBOX.Trash", "INBOX.Sent", "INBOX.Drafts", "INBOX.Archive", "INBOX.Clients"].map((p) => f(p, { sep: "." })))).toEqual({ INBOX: "inbox", "INBOX.Junk": "junk", "INBOX.spam": "junk", "INBOX.Trash": "trash", "INBOX.Sent": "sent", "INBOX.Drafts": "drafts", "INBOX.Archive": "archive", "INBOX.Clients": "other" });
    expect(roles(["İstenmeyen", "Çöp", "Çöp Kutusu", "Gönderilmiş Öğeler", "Taslaklar", "Arşiv"].map((p) => f(p)))).toEqual({ "İstenmeyen": "junk", "Çöp": "trash", "Çöp Kutusu": "trash", "Gönderilmiş Öğeler": "sent", Taslaklar: "drafts", "Arşiv": "archive" });
    expect(roles(["المهملات", "البريد العشوائي", "المسودات", "العناصر المرسلة"].map((p) => f(p)))).toEqual({ "المهملات": "trash", "البريد العشوائي": "junk", "المسودات": "drafts", "العناصر المرسلة": "sent" });
  });
  it("never takes a folder of theirs for the trash, and protects what is inside Sent, Drafts and Archive", () => {
    expect(roles([f("Clients"), f("Clients/Deleted"), f("Deleted offers"), f("Archive"), f("Archive/2020"), f("Drafts"), f("Drafts/Old")])).toMatchObject({ "Clients/Deleted": "other", "Deleted offers": "other", "Archive/2020": "archive", "Drafts/Old": "drafts" });
  });
  it("leaves out what Gmail only shows, and folders that can't be opened", () => {
    const list = [f("INBOX"), f("[Gmail]", { flags: ["\\Noselect"] }), f("[Gmail]/All Mail", { use: "\\All" }), f("[Gmail]/Starred", { use: "\\Flagged" }), f("[Gmail]/Bin", { use: "\\Trash" }), f("Trash")];
    expect(Object.keys(roles(list)).sort()).toEqual(["INBOX", "Trash", "[Gmail]/Bin"]);
    expect(trashOf(list, readFolders(list))).toBe("[Gmail]/Bin");
  });
});

it("reads the rules, and says them in words without what was typed", () => {
  const now = new Date("2026-08-31T12:00:00Z");
  expect(filterOf(rules({ olderMonths: 6 }), now).before).toEqual(new Date("2026-02-28T00:00:00Z"));
  expect(filterOf(rules({ olderMonths: 24 }), now).before).toEqual(new Date("2024-08-31T00:00:00Z"));
  expect(rulesText(rules({ emptySpam: true, olderMonths: 24 }))).toBe("Spam + older than 2 years");
  expect(rulesText(rules({ largerMb: 10, attachments: true, from: "boss@secret.example", subject: "salary" }))).toBe("Larger than 10 MB, with attachments, from a sender, with a word in the subject");
  expect(() => rulesInput.parse(rules())).toThrow("Choose what to clean up");
  expect(() => rulesInput.parse(rules({ olderMonths: 6 }))).toThrow("at least one folder");
  expect(() => rulesInput.parse(rules({ before: "2999-01-01", folders: ["INBOX"] }))).toThrow("in the past");
  expect(pack([1, 2, 3, 7, 9, 10])).toBe("1:3,7,9:10");
  expect(unpack("1:3,7,9:10")).toEqual([1, 2, 3, 7, 9, 10]);
});

it("writes mbox so that a line of a message never starts another one", async () => {
  const read = async (...chunks: string[]) => {
    const out: Buffer[] = [];
    for await (const b of asMbox("a@example.com", new Date("2026-01-02T03:04:05Z"), chunks.map((x) => Buffer.from(x)))) out.push(b);
    return Buffer.concat(out).toString();
  };
  expect(await read("Subject: x\r\n\r\nFrom here\r\n>From there\r\nnot From\r\n")).toBe("From a@example.com Fri Jan 02 03:04:05 2026\nSubject: x\n\n>From here\n>>From there\nnot From\n\n");
  // Wherever the pieces were cut.
  const whole = "Subject: x\r\n\r\nFrom here\r\nend";
  for (let i = 1; i < whole.length; i++) expect(await read(whole.slice(0, i), whole.slice(i))).toBe(await read(whole));
  const long = "y".repeat(70_000);
  expect(await read(long, "From z\r\n")).toContain(`${long}From z\n`);
});

describe("a mailbox", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser;
  let site: Awaited<ReturnType<typeof addSite>>;
  let box: ImapBox;
  let server: MailServer;
  let id: string;
  const deps: WorkDeps = { resolve: async () => "127.0.0.1", waitMs: 3_000, pauseMs: 0 };
  const mail = (uid: number, o: Partial<Mail> = {}): Mail => ({ uid, date: "2026-12-01", ...o });
  const uids = (f: string) => box.folders[f]!.mail.map((m) => m.uid);
  const row = async (cleanupId: string) => (await db.select().from(mailboxCleanups).where(eq(mailboxCleanups.id, cleanupId)))[0]!;
  const look = async (r: Partial<CleanupRules>, d: WorkDeps = {}) => {
    const cleanupId = await startPreview(owner, id, rules(r), yes);
    await runPreviews(ws.workspace.id, { ...deps, ...d });
    return getCleanup(owner, cleanupId);
  };
  const clean = async (r: Partial<CleanupRules>, mode: CleanupMode = "trash", d: WorkDeps = {}) => {
    const v = await look(r);
    await startCleanup(owner, v.id, { mode, typed: "info@example.com" }, yes);
    await runCleanups(ws.workspace.id, { ...deps, ...d });
    return getCleanup(owner, v.id);
  };
  /** As if the pause between two tries was over. */
  const wait = () => db.update(mailboxCleanups).set({ nextAt: null, leaseUntil: null }).where(eq(mailboxCleanups.mailboxId, id));
  const commands = () => server.seen.map((l) => l.split(" ").slice(1).join(" "));
  const all = ["INBOX", "Junk", "Trash", "Sent", "Archive", "Clients"];

  beforeEach(async () => {
    ws = await setupWorkspace();
    owner = ws.owner.ctx;
    site = await addSite(owner, "example.com");
    box = {
      password: PASSWORD, limit: 1000 * 1024,
      folders: {
        INBOX: { mail: [mail(1, { date: "2020-01-05", size: 20 * MB, subject: "Old and big", from: "shop@example.net" }), mail(2, { date: "2020-02-05", flags: ["\\Flagged"] }), mail(3, { size: 30 * MB, attachment: true }), mail(4, { subject: "Fatura İSTANBUL", from: "fatura@example.org" })] },
        Junk: { flags: "\\Junk", mail: [mail(11, { size: 2 * MB }), mail(12, { flags: ["\\Flagged"] })] },
        Trash: { flags: "\\Trash", mail: [mail(21, { size: 3 * MB })] },
        Sent: { flags: "\\Sent", mail: [mail(31, { date: "2019-01-01" })] },
        Drafts: { flags: "\\Drafts", mail: [mail(41, { date: "2019-01-01", flags: ["\\Draft"] })] },
        Archive: { flags: "\\Archive", mail: [mail(51, { date: "2019-01-01" })] },
        Clients: { mail: [mail(61, { date: "2020-06-01", flags: ["\\Draft"] }), mail(62, { date: "2020-06-02" })] },
      },
    };
    server = await imapBox(box);
    [id] = (await addMailboxes(owner, site.id, [{ address: "info@example.com", password: PASSWORD, webmailUrl: null, incomingHost: "mail.example.com", incomingPort: server.port, incomingSecurity: "none", outgoingHost: "" }])) as [string];
  });
  afterEach(() => server.close());

  it("the preview counts by folder, and changes nothing", async () => {
    const before = JSON.stringify(box.folders);
    const { folders } = await cleanupFolders(owner, id, yes, deps);
    expect(folders.map((f) => [f.name, f.role])).toEqual([["Inbox", "inbox"], ["Junk", "junk"], ["Trash", "trash"], ["Clients", "other"], ["Sent", "sent"], ["Archive", "archive"], ["Drafts", "drafts"]]);
    const v = await look({ emptySpam: true, emptyTrash: true, olderMonths: 24, folders: ["INBOX", "Clients", "Drafts"] });
    expect(v).toMatchObject({ state: "ready", what: "Spam + Trash + older than 2 years", total: 4, limitMb: 1000, usedMb: 55 });
    expect(v.found!.folders.map((f) => [f.path, f.messages, f.bytes])).toEqual([["Trash", 1, 3 * MB], ["Junk", 1, 2 * MB], ["INBOX", 1, 20 * MB], ["Clients", 1, expect.any(Number)]]);
    expect(v.found!.folders[2]).toMatchObject({ oldest: "2020-01-05T10:00:00.000Z", newest: "2020-01-05T10:00:00.000Z", sample: [{ subject: "Old and big", from: expect.stringContaining("shop@example.net"), bytes: 20 * MB }] });
    expect(JSON.stringify(box.folders)).toBe(before);
    expect(commands().filter((l) => /^(SELECT|UID (STORE|MOVE|COPY|EXPUNGE)|EXPUNGE)/.test(l))).toEqual([]);
    // Headers only.
    expect(commands().join("\n")).not.toMatch(/BODY(\.PEEK)?\[/);
  });

  it("the filters: size, attachments, sender, subject, starred, and a sample of 20", async () => {
    const found = async (r: Partial<CleanupRules>) => Object.values((await row((await look({ folders: all, ...r })).id)).uids ?? {}).flatMap(unpack).sort((a, b) => a - b);
    expect(await found({ largerMb: 10 })).toEqual([1, 3]);
    expect(await found({ attachments: true })).toEqual([3]);
    expect(await found({ from: "SHOP@" })).toEqual([1]);
    expect(await found({ subject: "istanbul" })).toEqual([4]);
    expect(await found({ before: "2020-02-05", folders: ["INBOX"] })).toEqual([1]);
    expect(await found({ before: "2020-03-01", folders: ["INBOX"], skipFlagged: false })).toEqual([1, 2]);
    expect(await found({ olderMonths: 12, largerMb: 25 })).toEqual([]);
    // Sent only when it was chosen. A draft in another folder stays too.
    expect(await found({ olderMonths: 60 })).toEqual([1, 31, 51, 62]);
    box.folders.INBOX!.mail = Array.from({ length: 45 }, (_, i) => mail(i + 1, { date: new Date(Date.UTC(2020, 0, i + 1)).toISOString(), subject: `n${i + 1}` }));
    await db.update(mailboxCleanups).set({ state: "cancelled" }).where(eq(mailboxCleanups.mailboxId, id));
    const [big] = (await look({ olderMonths: 6, folders: ["INBOX"] })).found!.folders;
    expect(big).toMatchObject({ messages: 45 });
    expect(big!.sample.map((s) => s.subject)).toEqual(Array.from({ length: 20 }, (_, i) => `n${45 - i}`));
  });

  it("moves to the trash, and deletes what was in the spam and the trash for good", async () => {
    const v = await look({ emptySpam: true, emptyTrash: true, olderMonths: 24, folders: ["INBOX"] });
    // These came or were starred after the preview.
    box.folders.Junk!.mail.push(mail(13));
    box.folders.INBOX!.mail.push(mail(5, { date: "2020-01-01" }));
    box.folders.INBOX!.mail.push(mail(6));
    await startCleanup(owner, v.id, { mode: "trash" }, yes);
    await runCleanups(ws.workspace.id, deps);
    expect(uids("Junk")).toEqual([12, 13]);
    expect(uids("INBOX")).toEqual([2, 3, 4, 5, 6]);
    // The one that was moved there just now.
    expect(box.folders.Trash!.mail).toMatchObject([{ subject: "Old and big" }]);
    const done = await getCleanup(owner, v.id);
    expect(done).toMatchObject({ state: "done", usedMb: 55, usedAfterMb: 50, progress: [{ path: "Trash", messages: 1 }, { path: "Junk", messages: 1 }, { path: "INBOX", messages: 1, bytes: 20 * MB }] });
    expect((await db.select().from(siteMailboxes).where(eq(siteMailboxes.id, id)))[0]).toMatchObject({ quotaUsedMb: 50, quotaSource: "imap" });
    const saved = await row(v.id);
    expect([saved.uids, saved.lease, saved.found!.folders.flatMap((f) => f.sample)]).toEqual([null, null, []]);
    expect((await lastCleanups(owner, [id]))[id]).toMatchObject({ state: "done" });
  });

  it("keeps what was starred since the preview", async () => {
    const v = await look({ olderMonths: 24, folders: ["INBOX"] });
    box.folders.INBOX!.mail[0]!.flags = ["\\Flagged"];
    await startCleanup(owner, v.id, { mode: "trash" }, yes);
    await runCleanups(ws.workspace.id, deps);
    expect(uids("INBOX")).toContain(1);
    expect(await getCleanup(owner, v.id)).toMatchObject({ state: "done", progress: [{ messages: 0 }] });
  });

  it("deletes for good only when the address was typed", async () => {
    const v = await look({ olderMonths: 24, folders: ["INBOX"] });
    await expect(startCleanup(owner, v.id, { mode: "delete", typed: "info@example.co" }, yes)).rejects.toThrow("Type info@example.com");
    await startCleanup(owner, v.id, { mode: "delete", typed: " INFO@example.com " }, yes);
    await expect(startCleanup(owner, v.id, { mode: "delete", typed: "info@example.com" }, yes)).rejects.toThrow("too old");
    await runCleanups(ws.workspace.id, deps);
    expect([uids("INBOX"), uids("Trash")]).toEqual([[2, 3, 4], [21]]);
  });

  it("on an old server, never takes along what someone else marked as deleted", async () => {
    box.capabilities = "IMAP4rev1";
    await server.close();
    server = await imapBox(box);
    await db.update(siteMailboxes).set({ incomingPort: server.port }).where(eq(siteMailboxes.id, id));
    box.folders.INBOX!.mail[2]!.flags = ["\\Deleted"];
    const v = await clean({ emptySpam: true, olderMonths: 24, folders: ["INBOX"] });
    expect(v.progress).toMatchObject([{ path: "Junk", messages: 1 }, { path: "INBOX", messages: 0, error: expect.stringContaining("marked as deleted") }]);
    expect([uids("INBOX"), uids("Junk")]).toEqual([[1, 2, 3, 4], [12]]);
    box.folders.INBOX!.mail[2]!.flags = [];
    expect((await clean({ olderMonths: 24, folders: ["INBOX"] })).progress).toMatchObject([{ messages: 1 }]);
    expect([uids("INBOX"), box.folders.Trash!.mail.length]).toEqual([[2, 3, 4], 2]);
  });

  it("in Gmail, goes through the trash to delete for good", async () => {
    box.capabilities = "IMAP4rev1 UIDPLUS MOVE SPECIAL-USE X-GM-EXT-1";
    await server.close();
    server = await imapBox(box);
    await db.update(siteMailboxes).set({ incomingPort: server.port }).where(eq(siteMailboxes.id, id));
    await clean({ olderMonths: 24, folders: ["INBOX", "Clients"] }, "delete", { batch: 1 });
    expect([uids("INBOX"), uids("Clients"), uids("Trash")]).toEqual([[2, 3, 4], [61], [21]]);
  });

  describe("with many messages", () => {
    beforeEach(() => {
      box.folders.INBOX!.mail = Array.from({ length: 1000 }, (_, i) => mail(i + 1, { date: "2020-01-01", size: 1024 }));
    });
    const old = { olderMonths: 24, folders: ["INBOX"] };

    it("works in batches, goes to the back of the line, and goes on from there", async () => {
      const v = await clean(old, "trash", { sliceMs: -1 });
      expect(v).toMatchObject({ state: "running", progress: [{ next: 200, messages: 200 }] });
      for (let i = 0; i < 5; i++) await runCleanups(ws.workspace.id, { ...deps, sliceMs: -1 });
      expect(await getCleanup(owner, v.id)).toMatchObject({ state: "done", progress: [{ next: 1000, messages: 1000, bytes: 1000 * 1024 }] });
      expect(uids("INBOX")).toEqual([]);
      expect(commands().filter((l) => l.startsWith("UID MOVE"))).toHaveLength(5);
    });

    it("counts right when the connection drops before or after the server did it", async () => {
      let moves = 0;
      box.drop = (c) => c === "MOVE" && (++moves === 2 ? "after" : moves === 3);
      const v = await clean(old);
      expect(v).toMatchObject({ state: "running", waiting: true });
      for (let i = 0; i < 3; i++) {
        await wait();
        await runCleanups(ws.workspace.id, deps);
      }
      expect(await getCleanup(owner, v.id)).toMatchObject({ state: "done", waiting: false, progress: [{ messages: 1000, bytes: 1000 * 1024 }] });
      expect(box.folders.Trash!.mail).toHaveLength(1001);
    });

    it("isn't touched by two workers, and a worker that died gives it back", async () => {
      const v = await look(old);
      await startCleanup(owner, v.id, { mode: "trash" }, yes);
      await db.update(mailboxCleanups).set({ lease: crypto.randomUUID(), leaseUntil: new Date(Date.now() + 60_000) }).where(eq(mailboxCleanups.id, v.id));
      expect(await runCleanups(ws.workspace.id, deps)).toBe(0);
      await wait();
      expect(await runCleanups(ws.workspace.id, deps)).toBe(1);
      expect(await getCleanup(owner, v.id)).toMatchObject({ state: "done" });
    });

    it("stops when someone says so, and says what was done", async () => {
      const v = await clean(old, "trash", { sliceMs: -1 });
      await cancelCleanup(owner, v.id);
      await runCleanups(ws.workspace.id, deps);
      expect(await getCleanup(owner, v.id)).toMatchObject({ state: "cancelled", progress: [{ messages: 200 }] });
      expect(uids("INBOX")).toHaveLength(800);
      const waiting = await look(old);
      expect(await cancelCleanup(owner, waiting.id)).toContain("Nothing was changed");
      expect((await row(waiting.id)).uids).toBeNull();
    });

    it("takes only so many at once, and says that there are more", async () => {
      const v = await look(old, { max: 300 });
      expect(v).toMatchObject({ total: 300, found: { more: true } });
      expect((await row(v.id)).uids).toEqual({ INBOX: "1:300" });
    });
  });

  it("tells which folder didn't work, and does the others", async () => {
    box.folders.INBOX!.refuse = ["MOVE"];
    const v = await clean({ olderMonths: 24, folders: ["INBOX", "Clients"] });
    expect(v).toMatchObject({ state: "done", progress: [{ path: "INBOX", messages: 0, error: expect.stringContaining("empty the trash first") }, { path: "Clients", messages: 1 }] });
    expect(JSON.stringify(await row(v.id))).not.toContain("secret words");
    const next = await look({ olderMonths: 24, folders: ["INBOX"] });
    box.folders.INBOX!.validity = 2;
    await startCleanup(owner, next.id, { mode: "trash" }, yes);
    await runCleanups(ws.workspace.id, deps);
    expect((await getCleanup(owner, next.id)).progress[0]!.error).toContain("changed since the preview");
  });

  it("without a trash folder, only deleting for good is left", async () => {
    delete box.folders.Trash;
    const v = await look({ emptyTrash: true, olderMonths: 24, folders: ["INBOX"] });
    expect(v.found).toMatchObject({ trash: null, notes: ["There is no trash folder in this mailbox."] });
    await expect(startCleanup(owner, v.id, { mode: "trash" }, yes)).rejects.toThrow("no trash folder");
  });

  it("stops at a wrong password, a private address, other settings and an archived mailbox", async () => {
    box.password = "fake-other";
    const wrong = await look({ emptySpam: true });
    expect(wrong).toMatchObject({ state: "failed", error: expect.stringContaining("Wrong username or password") });
    expect(server.seen.filter((l) => / LOGIN /.test(l))).toHaveLength(1);
    box.password = PASSWORD;
    await db.update(siteMailboxes).set({ incomingHost: "127.0.0.1" }).where(eq(siteMailboxes.id, id));
    server.seen.length = 0;
    expect(await look({ emptySpam: true }, { resolve: undefined })).toMatchObject({ state: "failed", error: expect.stringContaining("private address") });
    expect(server.seen).toEqual([]);
    await db.update(siteMailboxes).set({ incomingHost: "mail.example.com" }).where(eq(siteMailboxes.id, id));
    const v = await look({ emptySpam: true });
    await db.update(siteMailboxes).set({ incomingHost: "other.example.com" }).where(eq(siteMailboxes.id, id));
    await expect(startCleanup(owner, v.id, { mode: "trash" }, yes)).rejects.toThrow("changed since the preview");
    await db.update(siteMailboxes).set({ incomingHost: "mail.example.com" }).where(eq(siteMailboxes.id, id));
    await startCleanup(owner, v.id, { mode: "trash" }, yes);
    await setMailboxArchived(owner, id, true);
    await runCleanups(ws.workspace.id, deps);
    expect(await row(v.id)).toMatchObject({ state: "failed", error: "The mailbox was archived." });
    expect(uids("Junk")).toEqual([11, 12]);
  });

  it("only one at a time, and a preview gets too old", async () => {
    const first = await look({ emptySpam: true });
    const second = await look({ emptySpam: true });
    expect((await row(first.id)).state).toBe("cancelled");
    await db.update(mailboxCleanups).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(mailboxCleanups.id, second.id));
    await expect(startCleanup(owner, second.id, { mode: "trash" }, yes)).rejects.toThrow("too old");
    await runCleanups(ws.workspace.id, deps);
    expect(await row(second.id)).toMatchObject({ state: "expired", uids: null, found: null });
    const third = await look({ emptySpam: true });
    await startCleanup(owner, third.id, { mode: "trash" }, yes);
    await expect(startPreview(owner, id, rules({ emptySpam: true }), yes)).rejects.toThrow("being cleaned up already");
  });

  it("only for people who may, who were given the mailbox, and who typed their password", async () => {
    const admin = await ws.add("admin");
    const dev = (await ws.add("developer")).ctx;
    const r = rules({ emptySpam: true });
    for (const f of [() => cleanupFolders(owner, id, { confirmed: false }, deps), () => startPreview(owner, id, r, { confirmed: false })]) await expect(f()).rejects.toThrow("Confirm your password");
    expect(server.seen).toEqual([]);
    expect(admin.ctx.permissions.has("vault.cleanup")).toBe(true);
    await expect(startPreview(admin.ctx, id, r, yes)).rejects.toThrow("weren't given this mailbox");
    await setItemAccess(owner, { type: "mailbox", id }, { userIds: [admin.user.id, dev.id], teamIds: [] });
    await expect(startPreview(dev, id, r, yes)).rejects.toThrow("permission");
    expect((await listMailboxes(dev))[0]).toMatchObject({ canClean: false, canReveal: true });
    expect((await listMailboxes(admin.ctx))[0]).toMatchObject({ canClean: true });
    await expect(startPreview((await setupWorkspace()).owner.ctx, id, r, yes)).rejects.toThrow("not found");
    const v = await look({ emptySpam: true });
    // Someone else who may sees how it goes, but not the emails.
    expect((await getCleanup(admin.ctx, v.id)).found!.folders[0]).toMatchObject({ messages: 1, sample: [] });
    await expect(startCleanup(admin.ctx, v.id, { mode: "trash" }, yes)).rejects.toThrow("Someone else made this preview");
    await expect(startCleanup(owner, v.id, { mode: "trash" }, { confirmed: false })).rejects.toThrow("Confirm your password");
    await expect(copyOf(owner, v.id, { confirmed: false }, deps)).rejects.toThrow("Confirm your password");
    for (const f of [() => getCleanup(dev, v.id), () => cancelCleanup(dev, v.id), () => copyOf(dev, v.id, yes, deps)]) await expect(f()).rejects.toThrow("permission");
    await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, admin.member.roleId), eq(rolePermissions.permission, "vault.cleanup")));
    await expect(getCleanup(await reload(admin.ctx), v.id)).rejects.toThrow("permission");
  });

  it("needs IMAP", async () => {
    await db.update(siteMailboxes).set({ incomingType: "pop3" }).where(eq(siteMailboxes.id, id));
    await expect(startPreview(owner, id, rules({ emptySpam: true }), yes)).rejects.toThrow("needs IMAP");
    expect((await listMailboxes(owner))[0]).toMatchObject({ canClean: false });
  });

  describe("a copy first", () => {
    const unzip = (zip: Buffer) => {
      const files: Record<string, string> = {};
      let end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
      const count = zip.readUInt16LE(end + 10);
      end = zip.readUInt32LE(end + 16);
      for (let i = 0; i < count; i++) {
        const [packed, name, extra, comment, at] = [zip.readUInt32LE(end + 20), zip.readUInt16LE(end + 28), zip.readUInt16LE(end + 30), zip.readUInt16LE(end + 32), zip.readUInt32LE(end + 42)];
        const start = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28);
        files[zip.toString("utf8", end + 46, end + 46 + name)] = inflateRawSync(zip.subarray(start, start + packed)).toString("utf8");
        end += 46 + name + extra + comment;
      }
      return files;
    };
    const copyState = async (cleanupId: string, state: string) => vi.waitFor(async () => expect((await row(cleanupId)).copyState).toBe(state));

    it("is a zip of mbox files with exactly those messages, also big ones", async () => {
      const big = `From the start\r\n${"0123456789abcdef\r\n".repeat(150_000)}`;
      box.folders.INBOX!.mail[0] = mail(1, { date: "2020-01-05", subject: "Big", body: big });
      box.folders.INBOX!.mail[3] = mail(4, { date: "2020-01-06", subject: "مرحبا", body: "Small" });
      const before = JSON.stringify(box.folders);
      const v = await look({ emptySpam: true, olderMonths: 24, folders: ["INBOX"] });
      const { name, stream } = await copyOf(owner, v.id, yes, deps);
      await expect(startCleanup(owner, v.id, { mode: "trash" }, yes)).rejects.toThrow("Wait until the copy");
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      const files = unzip(Buffer.concat(chunks));
      expect(name).toMatch(/^info@example\.com-\d{4}-\d\d-\d\d\.zip$/);
      expect(Object.keys(files).sort()).toEqual(["Inbox.mbox", "Junk.mbox"]);
      expect(files["Inbox.mbox"]!.match(/^From /gm)).toHaveLength(2);
      expect(files["Inbox.mbox"]).toContain(`\n\n>From the start\n${"0123456789abcdef\n".repeat(150_000)}`);
      expect(files["Inbox.mbox"]).toContain("Subject: مرحبا\n\nSmall\n");
      expect(JSON.stringify(box.folders)).toBe(before);
      await copyState(v.id, "done");
      await startCleanup(owner, v.id, { mode: "trash" }, yes);
      expect(JSON.stringify(await listVaultEvents(owner, { itemId: id }))).toContain("export");
    });

    it("says so when it broke off, and isn't taken for a whole one", async () => {
      const v = await look({ emptySpam: true, olderMonths: 24, folders: ["INBOX"] });
      let bodies = 0;
      box.drop = (c) => c === "FETCH" && ++bodies > 2;
      const { stream } = await copyOf(owner, v.id, yes, deps);
      await expect((async () => { for await (const _ of stream) void _; })()).rejects.toThrow();
      await copyState(v.id, "failed");
      box.drop = undefined;
      const again = await copyOf(owner, v.id, yes, deps);
      again.stream.destroy();
      await copyState(v.id, "failed");
    });
  });

  it("is in the history and told to the technical person, without anything from the emails", async () => {
    const spies = (["log", "error", "warn", "info"] as const).map((k) => vi.spyOn(console, k));
    const dev = await ws.add("developer");
    const designer = await ws.add("designer");
    const v = await clean({ emptySpam: true, olderMonths: 24, from: "shop", folders: ["INBOX"] });
    box.drop = () => true;
    await look({ emptySpam: true });
    const detail = "2 messages, 22 MB (Spam + older than 2 years, from a sender), moved to Trash, Spam and Trash deleted for good";
    const log = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, ws.workspace.id), eq(activityLog.targetType, "mailbox"))).orderBy(activityLog.createdAt);
    expect(log.map((l) => l.action)).toEqual(["mailbox.create", "mailbox.cleanup_start", "mailbox.cleanup"]);
    expect(log.at(-1)).toMatchObject({ actorUserId: owner.id, targetName: "info@example.com", data: { what: detail } });
    expect((await listVaultEvents(owner, { itemId: id }))[0]).toMatchObject({ action: "cleanup", detail, itemName: "info@example.com" });
    const news = await db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.type, "vault.mailbox_cleaned")));
    expect(news).toMatchObject([{ severity: "info", siteId: site.id, payload: { state: "done", freedMb: 2 } }]);
    expect(renderEvent("vault", { ...news[0]!, site: { id: site.id, name: "Example", domain: "example.com" } }, "Africa/Cairo")).toMatchObject({ title: expect.stringContaining("cleaned up info@example.com"), lines: [`${detail}.`, expect.stringContaining("Space freed: 2 MB. Used now:")] });
    const told = (await db.select().from(inboxItems).where(and(eq(inboxItems.workspaceId, ws.workspace.id), eq(inboxItems.kind, "vault.mailbox_cleaned")))).map((i) => i.userId);
    expect(told).toContain(dev.user.id);
    expect(told).not.toContain(designer.user.id);
    const kept = JSON.stringify([log, news, await listVaultEvents(owner, {}), await getCleanup(owner, v.id), (await row(v.id)).found, spies.map((s) => s.mock.calls)]);
    for (const secret of [PASSWORD, "Old and big", "shop@example.net"]) expect(kept).not.toContain(secret);
    for (const s of spies) s.mockRestore();
  });

  it("the alert of a full mailbox leads here", () => {
    const { actions } = renderEvent("vault", { id: "x", type: "vault.mailbox_full", severity: "warning", createdAt: new Date(), payload: { mailboxId: id, address: "info@example.com", percent: 90, used: 900, limit: 1000 }, site: { id: site.id, name: "Example", domain: "example.com" } }, "Africa/Cairo");
    expect(actions[0]).toEqual({ label: "Free up space", href: `https://support.test/sites/${site.id}/accounts?cleanup=${id}#${id}` });
  });
});
