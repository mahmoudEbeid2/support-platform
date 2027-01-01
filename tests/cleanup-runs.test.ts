import { inflateRawSync } from "node:zlib";
import { and, asc, eq, isNotNull } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { renderEvent } from "@/core/events/service";
import { inboxItems } from "@/core/inbox/schema";
import type { CurrentUser } from "@/core/permissions/can";
import { rolePermissions } from "@/core/permissions/schema";
import { listVaultEvents } from "@/modules/vault/audit";
import { copiesOf } from "@/modules/vault/cleanup/copy";
import { beyondTrash, scheduleText, SUGGESTED, totals, totalsText, type PolicyInput, type Scope } from "@/modules/vault/cleanup/many";
import { runMany, startDue } from "@/modules/vault/cleanup/many-work";
import { deletePolicy, listPolicies, nextTime, policiesOf, savePolicy, switchPolicy } from "@/modules/vault/cleanup/policies";
import { cancelRun, chooseCopies, getRun, openRun, policyRuns, startRun, startRunPreview } from "@/modules/vault/cleanup/runs";
import { lastCleanups, startCleanup, startPreview } from "@/modules/vault/cleanup/service";
import { runCleanups, runPreviews, type WorkDeps } from "@/modules/vault/cleanup/work";
import { rulesText, type CleanupRules } from "@/modules/vault/cleanup/words";
import { setItemAccess } from "@/modules/vault/items";
import { addMailboxes } from "@/modules/vault/mailboxes";
import { cleanupPolicies, cleanupRuns, mailboxCleanups, siteMailboxes } from "@/modules/vault/schema";
import { addSite, setupWorkspace } from "./helpers";
import { imapBox, type ImapBox, type Mail } from "./imap-box";
import type { MailServer } from "./mail-servers";

const PASSWORD = "fake-mail-pass-1";
const MB = 1024 * 1024;
const yes = { confirmed: true };
const all = { kind: "all" } as Scope;
const DAY = 86_400_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const rules = (r: Partial<CleanupRules> = {}): CleanupRules => ({ emptySpam: false, emptyTrash: false, olderMonths: null, olderDays: null, before: null, largerMb: null, attachments: false, from: "", subject: "", folders: [], roles: ["inbox", "other"], skipFlagged: true, ...r });
const policy = (r: Partial<CleanupRules>, o: Partial<PolicyInput> = {}): PolicyInput => ({ name: "Weekly spam", enabled: true, dryRun: false, scope: all, rules: rules(r), every: "weekly", weekday: 0, monthday: 1, at: "03:30", ...o });

describe("words and times", () => {
  it("says the rules by kinds of folders", () => {
    expect(rulesText(SUGGESTED[0]!.rules)).toBe("Spam older than 30 days");
    expect(rulesText(rules({ emptySpam: true, olderMonths: 24 }))).toBe("Spam + Inbox, other folders older than 2 years");
    expect(rulesText(rules({ olderDays: 30, from: "boss@secret.example" }))).not.toContain("boss");
    expect([beyondTrash(SUGGESTED[0]!.rules), beyondTrash(SUGGESTED[1]!.rules), beyondTrash(rules({ emptySpam: true })), beyondTrash(rules({ olderMonths: 24 }))]).toEqual([false, false, false, true]);
  });
  it("finds the next time in the time zone of the workspace", () => {
    const now = new Date("2026-11-04T12:00:00Z"); // A Wednesday; Cairo is two hours ahead in winter.
    const next = (o: Partial<PolicyInput>) => nextTime(policy({}, o), "Africa/Cairo", now).toISOString();
    expect(next({ every: "daily" })).toBe("2026-11-05T01:30:00.000Z");
    expect(next({ every: "daily", at: "15:00" })).toBe("2026-11-04T13:00:00.000Z");
    expect(next({ every: "weekly", weekday: 3 })).toBe("2026-11-11T01:30:00.000Z");
    expect(next({ every: "monthly", monthday: 4 })).toBe("2026-12-04T01:30:00.000Z");
    expect(next({ every: "monthly", monthday: 28 })).toBe("2026-11-28T01:30:00.000Z");
    expect(scheduleText(policy({}))).toBe("Every Sunday at 03:30");
  });
});

describe("many mailboxes", () => {
  let ws: Awaited<ReturnType<typeof setupWorkspace>>;
  let owner: CurrentUser;
  let servers: MailServer[];
  let one: Awaited<ReturnType<typeof addSite>>;
  let two: Awaited<ReturnType<typeof addSite>>;
  /** By address. The user name is not sent to the box, so each mailbox has a server of its own, on one of two addresses. */
  let boxes: Record<string, ImapBox>;
  let ids: Record<string, string>;
  const IP: Record<string, string> = { "mail.one.example.com": "127.0.0.1", "mx.one.example.com": "127.0.0.1", "mail.two.example.com": "127.0.0.2" };
  const deps: WorkDeps = { resolve: async (h) => IP[h] ?? Promise.reject(Object.assign(new Error("no"), { code: "ENOTFOUND" })), waitMs: 3_000, pauseMs: 0 };
  const mail = (uid: number, o: Partial<Mail> = {}): Mail => ({ uid, date: ago(5), size: MB, ...o });
  const fresh = (): ImapBox => ({
    password: PASSWORD, limit: 1000 * 1024,
    folders: {
      INBOX: { mail: [mail(1, { date: "2020-01-05", size: 10 * MB, subject: "Old and big", from: "shop@example.net" }), mail(2, { date: "2020-02-05", flags: ["\\Flagged"] }), mail(3)] },
      Junk: { flags: "\\Junk", mail: [mail(11, { date: ago(60), size: 2 * MB }), mail(12)] },
      Trash: { flags: "\\Trash", mail: [mail(21, { date: ago(60), size: 3 * MB })] },
      Sent: { flags: "\\Sent", mail: [mail(31, { date: "2019-01-01" })] },
      Drafts: { flags: "\\Drafts", mail: [mail(41, { date: "2019-01-01" })] },
    },
  });
  const uids = (a: string, f: string) => boxes[a]!.folders[f]!.mail.map((m) => m.uid);
  const add = async (siteId: string, address: string, host: string) => {
    boxes[address] = fresh();
    const s = await imapBox(boxes[address], IP[host]);
    servers.push(s);
    ids[address] = (await addMailboxes(owner, siteId, [{ address, password: PASSWORD, webmailUrl: null, incomingHost: host, incomingPort: s.port, incomingSecurity: "none", outgoingHost: "" }]))[0]!;
  };
  const wake = () => db.update(mailboxCleanups).set({ nextAt: null }).where(eq(mailboxCleanups.workspaceId, ws.workspace.id));
  /** Both workers, until nothing is left. */
  const drain = async (d: WorkDeps = {}, rounds = 60) => {
    for (let i = 0; i < rounds; i++) {
      await wake();
      if (!(await Promise.all([runMany(ws.workspace.id, { ...deps, ...d }), runMany(ws.workspace.id, { ...deps, ...d })])).some(Boolean)) return;
    }
    throw new Error("it never ends");
  };
  const look = async (r: Partial<CleanupRules>, scope = all, user = owner) => {
    const id = await startRunPreview(user, scope, rules(r), yes);
    await drain();
    return getRun(user, id);
  };
  const row = (v: Awaited<ReturnType<typeof getRun>>, a: string) => v.rows.find((x) => x.address === a)!;
  const due = (id: string) => db.update(cleanupPolicies).set({ nextAt: new Date(Date.now() - 1000) }).where(eq(cleanupPolicies.id, id));
  const runPolicy = async (id: string) => {
    await due(id);
    await drain();
    return (await policyRuns(owner))[0]!;
  };
  const [A, B, C] = ["a@one.example.com", "b@one.example.com", "c@two.example.com"];

  beforeEach(async () => {
    [servers, boxes, ids] = [[], {}, {}];
    ws = await setupWorkspace();
    owner = ws.owner.ctx;
    one = await addSite(owner, "one.example.com");
    two = await addSite(owner, "two.example.com");
    await add(one.id, A, "mail.one.example.com");
    // Another name for the same server.
    await add(one.id, B, "mx.one.example.com");
    await add(two.id, C, "mail.two.example.com");
  });
  afterEach(async () => void (await Promise.all(servers.map((s) => s.close()))));

  it("the preview adds up what each mailbox has, and changes nothing", async () => {
    const before = JSON.stringify(boxes);
    const v = await look({ emptySpam: true, olderMonths: 24 });
    expect(v).toMatchObject({ state: "ready", skipped: [], what: "Spam + Inbox, other folders older than 2 years" });
    expect(v.rows.map((x) => [x.address, x.messages, x.bytes, x.usedMb])).toEqual([A, B, C].map((a) => [a, 3, 13 * MB, 20]));
    expect(row(v, A).oldest).toBe("2020-01-05T10:00:00.000Z");
    expect(totalsText(totals(v.rows, "trash"))).toBe("3 mailboxes on 2 sites · 9 messages · 39 MB");
    expect([totals(v.rows, "trash").freed, totals(v.rows, "delete").freed]).toEqual([9 * MB, 39 * MB]);
    expect(JSON.stringify(boxes)).toBe(before);
    expect(servers.flatMap((s) => s.seen).join("\n")).not.toMatch(/BODY|ENVELOPE|SELECT/);
    expect(JSON.stringify(await db.select().from(mailboxCleanups).where(eq(mailboxCleanups.runId, v.id)))).not.toContain("Old and big");
  });

  it("takes one site, chosen sites or all, and leaves out archived ones", async () => {
    const found = async (scope: Scope) => (await look({ emptySpam: true }, scope)).rows.map((x) => x.address);
    expect(await found({ kind: "sites", ids: [one.id] })).toEqual([A, B]);
    expect(await found({ kind: "mailboxes", ids: [ids[C]!, ids[A]!] })).toEqual([A, C]);
    await db.update(siteMailboxes).set({ archivedAt: new Date() }).where(eq(siteMailboxes.id, ids[B]!));
    expect(await found(all)).toEqual([A, C]);
    await expect(startRunPreview(owner, { kind: "sites", ids: [] }, rules({ emptySpam: true }), yes)).rejects.toThrow("Choose at least one");
    await expect(startRunPreview(owner, all, rules(), yes)).rejects.toThrow("Choose what to clean up");
    await expect(startRunPreview(owner, all, rules({ olderMonths: 6, roles: [] }), yes)).rejects.toThrow("at least one folder");
  });

  it("says why a mailbox is skipped: POP3, a wrong password, no server, no password", async () => {
    await add(two.id, "d@two.example.com", "mail.two.example.com");
    await add(two.id, "e@two.example.com", "gone.example.com");
    const set = (a: string, v: Partial<typeof siteMailboxes.$inferInsert>) => db.update(siteMailboxes).set(v).where(eq(siteMailboxes.id, ids[a]!));
    await set(A!, { incomingType: "pop3" });
    await set(B!, { loginStatus: "failed", loginResult: { incoming: { kind: "auth" }, outgoing: { kind: "off" } } });
    boxes["d@two.example.com"]!.password = "fake-other";
    const v = await look({ emptySpam: true });
    expect(v.rows.map((x) => x.address)).toEqual([C]);
    expect(Object.fromEntries(v.skipped.map((s) => [s.address, s.why]))).toEqual({ [A!]: expect.stringContaining("needs IMAP"), [B!]: expect.stringContaining("Wrong username or password"), "d@two.example.com": expect.stringContaining("Wrong username or password"), "e@two.example.com": expect.any(String) });
    // Known to be wrong: not tried. Found out now: tried once.
    expect([servers[1]!.seen.length, servers[3]!.seen.filter((l) => l.includes("LOGIN")).length]).toEqual([0, 1]);
  });

  it("only the mailboxes someone was given, with their own password, and only by who made the preview", async () => {
    const admin = (await ws.add("admin")).ctx;
    await expect(startRunPreview(owner, all, rules({ emptySpam: true }), { confirmed: false })).rejects.toThrow("Confirm your password");
    await expect(startRunPreview((await ws.add("developer")).ctx, all, rules({ emptySpam: true }), yes)).rejects.toThrow("permission");
    await setItemAccess(owner, { type: "mailbox", id: ids[A]! }, { userIds: [admin.id], teamIds: [] });
    const v = await look({ emptySpam: true }, all, admin);
    expect([v.rows.map((x) => x.address), v.skipped.map((s) => [s.address, s.why])]).toEqual([[A], [[B, "You weren't given this mailbox."], [C, "You weren't given this mailbox."]]]);
    await expect(startRun(owner, v.id, { mode: "trash", off: [] }, yes)).rejects.toThrow("Someone else made this preview");
    await expect(getRun((await ws.add("admin")).ctx, v.id)).rejects.toThrow("isn't there");
    await expect(getRun((await setupWorkspace()).owner.ctx, v.id)).rejects.toThrow("isn't there");
    await expect(startRun(admin, v.id, { mode: "trash", off: [] }, { confirmed: false })).rejects.toThrow("Confirm your password");
    // Taken away in the meantime.
    await setItemAccess(owner, { type: "mailbox", id: ids[A]! }, { userIds: [], teamIds: [] });
    await expect(startRun(admin, v.id, { mode: "trash", off: [] }, yes)).rejects.toThrow("nothing to clean up");
    expect(uids(A!, "Junk")).toEqual([11, 12]);
  });

  it("cleans up what stays ticked, and tells it once for each site", async () => {
    const dev = await ws.add("developer");
    const v = await look({ emptySpam: true, olderMonths: 24 });
    await startRun(owner, v.id, { mode: "trash", off: [row(v, B!).id] }, yes);
    await drain();
    expect([uids(A!, "Junk"), uids(A!, "INBOX"), boxes[A!]!.folders.Trash!.mail.length, uids(A!, "Sent"), uids(A!, "Drafts")]).toEqual([[], [2, 3], 2, [31], [41]]);
    expect([uids(B!, "Junk"), uids(B!, "INBOX")]).toEqual([[11, 12], [1, 2, 3]]);
    const done = await getRun(owner, v.id);
    expect(done).toMatchObject({ state: "done", summary: { mailboxes: 2, sites: 2, messages: 6, bytes: 26 * MB, freed: 6 * MB, failed: 0, skipped: 0 }, skipped: [{ address: B, why: "You left it out." }] });
    expect(row(done, A!)).toMatchObject({ usedAfterMb: 17, done: { messages: 3 } });
    expect((await db.select().from(siteMailboxes).where(eq(siteMailboxes.id, ids[C]!)))[0]).toMatchObject({ quotaUsedMb: 17, quotaSource: "imap" });
    const log = (await db.select().from(activityLog).where(eq(activityLog.workspaceId, ws.workspace.id)).orderBy(asc(activityLog.createdAt))).filter((l) => l.targetType === "cleanup_run" || l.action.startsWith("mailbox.clean"));
    expect(log.map((l) => l.action)).toEqual(["mailbox.run_start", "mailbox.run"]);
    expect(log[1]).toMatchObject({ targetName: "2 mailboxes", data: { sites: ["one.example.com: 3 messages, 13 MB", "two.example.com: 3 messages, 13 MB"] } });
    expect(await listVaultEvents(owner, { itemId: ids[A]! })).toMatchObject([{ action: "cleanup", detail: expect.stringContaining("3 messages, 13 MB") }, { action: "create" }]);
    const news = await db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.module, "vault")));
    expect(news.map((n) => [n.type, n.siteId]).sort()).toEqual([["vault.site_cleaned", one.id], ["vault.site_cleaned", two.id]].sort());
    expect(renderEvent("vault", { ...news.find((n) => n.siteId === one.id)!, site: { id: one.id, name: "One", domain: "one.example.com" } }, "UTC")).toMatchObject({ title: expect.stringContaining("cleaned up 1 mailbox of One"), lines: expect.arrayContaining([`${A}: 3 messages, 13 MB`]) });
    expect(await db.$count(inboxItems, and(eq(inboxItems.userId, dev.user.id), eq(inboxItems.kind, "vault.mailbox_cleaned")))).toBe(2);
  });

  it("deletes for good only after DELETE ALL", async () => {
    const v = await look({ olderMonths: 24 }, { kind: "sites", ids: [two.id] });
    await expect(startRun(owner, v.id, { mode: "delete", typed: "delete all", off: [] }, yes)).rejects.toThrow("Type DELETE ALL");
    await startRun(owner, v.id, { mode: "delete", typed: "DELETE ALL", off: [] }, yes);
    await expect(startRun(owner, v.id, { mode: "delete", typed: "DELETE ALL", off: [] }, yes)).rejects.toThrow("too old");
    await drain();
    expect([uids(C!, "INBOX"), uids(C!, "Trash")]).toEqual([[2, 3], [21]]);
  });

  it("a mailbox without a trash folder is left out of moving, and the others go on", async () => {
    delete boxes[A!]!.folders.Trash;
    const v = await look({ olderMonths: 24 });
    await startRun(owner, v.id, { mode: "trash", off: [] }, yes);
    await drain();
    expect((await getRun(owner, v.id)).skipped).toMatchObject([{ address: A, why: expect.stringContaining("no trash folder") }]);
    expect([uids(A!, "INBOX"), uids(B!, "INBOX")]).toEqual([[1, 2, 3], [2, 3]]);
  });

  it("works on one mailbox of a server at a time, and on two servers at once", async () => {
    await add(two.id, "d@two.example.com", "mail.two.example.com");
    IP["mail.three.example.com"] = "127.0.0.3";
    await add(two.id, "e@two.example.com", "mail.three.example.com");
    let most = 0;
    const clash: string[] = [];
    const watch = async () => {
      const held = (await db.select({ host: mailboxCleanups.host, until: mailboxCleanups.leaseUntil }).from(mailboxCleanups).where(and(eq(mailboxCleanups.workspaceId, ws.workspace.id), isNotNull(mailboxCleanups.leaseUntil)))).map((x) => x.host!);
      most = Math.max(most, held.length);
      if (new Set(held).size !== held.length) clash.push(held.join());
    };
    for (const b of Object.values(boxes)) b.drop = () => (void watch(), false);
    const id = await startRunPreview(owner, all, rules({ emptySpam: true, olderMonths: 24 }), yes);
    // More workers than allowed don't make it more.
    const step = () => runMany(ws.workspace.id, { ...deps, batch: 1 });
    const flood = async () => { for (let i = 0; i < 40; i++) { await wake(); if (!(await Promise.all([step(), step(), step(), step()])).some(Boolean)) return; } };
    await flood();
    await startRun(owner, id, { mode: "trash", off: [] }, yes);
    await flood();
    expect(await getRun(owner, id)).toMatchObject({ state: "done", summary: { mailboxes: 5, messages: 15 } });
    expect([most, clash]).toEqual([2, []]);
    // Two names of one server: never both at once.
    most = 0;
    await startRunPreview(owner, { kind: "sites", ids: [one.id] }, rules({ emptySpam: true, olderMonths: 24, skipFlagged: false }), yes);
    await flood();
    expect([most, clash]).toEqual([1, []]);
  });

  it("goes on after a break in the middle, and after a worker died", async () => {
    for (const a of [A!, C!]) boxes[a]!.folders.INBOX!.mail = Array.from({ length: 600 }, (_, i) => mail(i + 1, { date: "2020-01-01", size: 1024 }));
    const v = await look({ olderMonths: 24 }, { kind: "mailboxes", ids: [ids[A]!, ids[C]!] });
    await startRun(owner, v.id, { mode: "trash", off: [] }, yes);
    let n = 0;
    boxes[A!]!.drop = (c) => c === "MOVE" && ++n === 2 && "after";
    await runMany(ws.workspace.id, { ...deps, sliceMs: -1 });
    expect(await getRun(owner, v.id)).toMatchObject({ state: "running" });
    await db.update(mailboxCleanups).set({ lease: crypto.randomUUID(), leaseUntil: new Date(Date.now() - 1000) }).where(eq(mailboxCleanups.runId, v.id));
    await drain({ sliceMs: -1 });
    expect(await getRun(owner, v.id)).toMatchObject({ state: "done", summary: { mailboxes: 2, messages: 1200 } });
    expect([uids(A!, "INBOX"), uids(C!, "INBOX")]).toEqual([[], []]);
  });

  it("stops all of them: what was done stays done, and the rest isn't touched", async () => {
    // Either one can be the first.
    for (const a of [A!, B!]) boxes[a]!.folders.INBOX!.mail = Array.from({ length: 600 }, (_, i) => mail(i + 1, { date: "2020-01-01", size: 1024 }));
    const v = await look({ olderMonths: 24 }, { kind: "sites", ids: [one.id] });
    await startRun(owner, v.id, { mode: "trash", off: [] }, yes);
    await runMany(ws.workspace.id, { ...deps, sliceMs: -1 });
    await cancelRun(owner, v.id);
    await drain();
    const done = await getRun(owner, v.id);
    expect(done).toMatchObject({ state: "cancelled", skipped: [] });
    expect([done.summary!.messages, ...[A!, B!].map((a) => uids(a, "INBOX").length).sort()]).toEqual([200, 400, 600]);
    const next = await startRunPreview(owner, all, rules({ emptySpam: true }), yes);
    expect(await cancelRun(owner, next)).toContain("Nothing was changed");
    await drain();
    expect((await getRun(owner, next)).state).toBe("cancelled");
  });

  it("gets along with cleaning up one mailbox", async () => {
    const single = await startPreview(owner, ids[A]!, { ...rules({ emptySpam: true }), folders: [] }, yes);
    await runPreviews(ws.workspace.id, deps);
    await startCleanup(owner, single, { mode: "trash" }, yes);
    const v = await look({ emptySpam: true });
    expect(v.skipped).toMatchObject([{ address: A, why: "It is being cleaned up already." }]);
    await expect(startCleanup(owner, row(v, B!).id, { mode: "trash" }, yes)).rejects.toThrow("one of many");
    expect(await lastCleanups(owner, [ids[B]!])).toEqual({});
    await startPreview(owner, ids[B]!, { ...rules({ emptySpam: true }), folders: [] }, yes);
    expect((await getRun(owner, v.id)).skipped.map((s) => s.address)).toEqual([A, B]);
    // The loop for single ones leaves those of a run alone.
    await startRun(owner, v.id, { mode: "trash", off: [] }, yes);
    await runCleanups(ws.workspace.id, deps);
    expect([uids(A!, "Junk"), uids(C!, "Junk")]).toEqual([[], [11, 12]]);
    expect(await openRun(owner)).toBe(v.id);
    expect(await openRun(owner, one.id)).toBeNull();
  });

  it("a preview gets too old", async () => {
    const v = await look({ emptySpam: true });
    const past = new Date(Date.now() - 1000);
    await db.update(cleanupRuns).set({ expiresAt: past }).where(eq(cleanupRuns.id, v.id));
    await expect(startRun(owner, v.id, { mode: "trash", off: [] }, yes)).rejects.toThrow("too old");
    await drain();
    expect((await getRun(owner, v.id)).state).toBe("expired");
  });

  describe("the copy", () => {
    const unzip = (zip: Buffer) => {
      const files: Record<string, string> = {};
      let at = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]));
      const count = zip.readUInt16LE(at + 10);
      at = zip.readUInt32LE(at + 16);
      for (let i = 0; i < count; i++) {
        const [packed, name, extra, comment, from] = [zip.readUInt32LE(at + 20), zip.readUInt16LE(at + 28), zip.readUInt16LE(at + 30), zip.readUInt16LE(at + 32), zip.readUInt32LE(at + 42)];
        const start = from + 30 + zip.readUInt16LE(from + 26) + zip.readUInt16LE(from + 28);
        files[zip.toString("utf8", at + 46, at + 46 + name)] = inflateRawSync(zip.subarray(start, start + packed)).toString("utf8");
        at += 46 + name + extra + comment;
      }
      return files;
    };
    const copyState = (id: string, state: string) => vi.waitFor(async () => expect((await getRun(owner, id)).copy).toBe(state));
    beforeEach(() => {
      // Real sizes.
      for (const b of Object.values(boxes)) for (const f of Object.values(b.folders)) for (const m of f.mail) delete m.size;
    });

    it("is one zip with one mbox for each mailbox that is ticked", async () => {
      const v = await look({ emptySpam: true, olderMonths: 24 });
      await chooseCopies(owner, v.id, [row(v, B!).id], yes);
      const { name, stream } = await copiesOf(owner, v.id, yes, deps);
      await expect(startRun(owner, v.id, { mode: "trash", off: [] }, yes)).rejects.toThrow("Wait until the copies");
      const chunks: Buffer[] = [];
      for await (const c of stream) chunks.push(c as Buffer);
      const files = unzip(Buffer.concat(chunks));
      expect(name).toMatch(/^mailboxes-\d{4}-\d\d-\d\d\.zip$/);
      expect(Object.keys(files).sort()).toEqual([`${A}.mbox`, `${C}.mbox`]);
      expect(files[`${A}.mbox`]!.match(/^From /gm)).toHaveLength(3);
      expect(files[`${A}.mbox`]).toContain("Subject: Old and big");
      await copyState(v.id, "done");
      expect((await listVaultEvents(owner, { itemId: ids[A]! }))[0]).toMatchObject({ action: "export" });
      expect((await listVaultEvents(owner, { itemId: ids[B]! }))[0]).toMatchObject({ action: "create" });
    });

    it("isn't taken for a whole one when a mailbox broke off", async () => {
      const v = await look({ emptySpam: true });
      boxes[C!]!.drop = (c) => c === "FETCH";
      const { stream } = await copiesOf(owner, v.id, yes, deps);
      await expect((async () => { for await (const _ of stream) void _; })()).rejects.toThrow();
      await copyState(v.id, "failed");
      await expect(copiesOf(owner, v.id, { confirmed: false }, deps)).rejects.toThrow("Confirm your password");
    });
  });

  describe("policies", () => {
    it("the first run only looks, and the next one does it", async () => {
      const id = await savePolicy(owner, null, SUGGESTED[0]!, yes);
      const dry = await runPolicy(id);
      expect(dry).toMatchObject({ state: "done", dry: true, who: "Empty Spam older than 30 days", summary: { mailboxes: 3, messages: 3, bytes: 6 * MB, freed: 0 } });
      expect(uids(A!, "Junk")).toEqual([11, 12]);
      expect(await listPolicies(owner)).toMatchObject([{ tried: true, enabled: true }]);
      const [next] = await db.select().from(cleanupPolicies).where(eq(cleanupPolicies.id, id));
      expect(next!.nextAt!.getTime()).toBeGreaterThan(Date.now());
      const real = await runPolicy(id);
      expect(real).toMatchObject({ state: "done", dry: false, mode: "trash", summary: { mailboxes: 3, messages: 3, freed: 6 * MB } });
      expect([uids(A!, "Junk"), uids(A!, "INBOX"), uids(A!, "Trash")]).toEqual([[12], [1, 2, 3], [21]]);
      // Other rules are looked at again first. Another time isn't other rules.
      await savePolicy(owner, id, { ...SUGGESTED[0]!, at: "05:00" }, yes);
      expect(await listPolicies(owner)).toMatchObject([{ tried: true }]);
      await savePolicy(owner, id, { ...SUGGESTED[0]!, rules: { ...SUGGESTED[0]!.rules, olderDays: 90 } }, yes);
      expect(await listPolicies(owner)).toMatchObject([{ tried: false }]);
    });

    it("a dry one never does more than look", async () => {
      const id = await savePolicy(owner, null, policy({ emptySpam: true }, { dryRun: true }), yes);
      expect([(await runPolicy(id)).dry, (await runPolicy(id)).dry]).toEqual([true, true]);
      expect(uids(A!, "Junk")).toEqual([11, 12]);
    });

    it("never deletes for good outside the spam and the trash", async () => {
      await expect(savePolicy(owner, null, { ...policy({ olderMonths: 24 }), mode: "delete" }, yes)).rejects.toThrow("can't delete for good");
      await expect(savePolicy(owner, null, policy({ before: "2020-01-01" }), yes)).rejects.toThrow("choose an age");
      const inbox = await savePolicy(owner, null, policy({ olderMonths: 24 }, { name: "Old inbox" }), yes);
      const trash = await savePolicy(owner, null, { ...SUGGESTED[1]!, rules: { ...SUGGESTED[1]!.rules } }, yes);
      for (const id of [inbox, trash]) await runPolicy(id);
      expect(await runPolicy(inbox)).toMatchObject({ mode: "trash", summary: { messages: 3, freed: 0 } });
      // The email from 2020 is in the trash since a moment ago, not since 2020.
      await runPolicy(trash);
      expect(boxes[A!]!.folders.Trash!.mail).toMatchObject([{ subject: "Old and big" }]);
      // Also when the whole trash is emptied.
      const whole = await savePolicy(owner, null, policy({ emptyTrash: true }, { name: "Whole trash" }), yes);
      for (let i = 0; i < 2; i++) await runPolicy(whole);
      expect(boxes[A!]!.folders.Trash!.mail).toHaveLength(1);
      await db.update(mailboxCleanups).set({ finishedAt: new Date(Date.now() - 31 * DAY) }).where(isNotNull(mailboxCleanups.intoTrash));
      await runPolicy(trash);
      expect(boxes[A!]!.folders.Trash!.mail).toHaveLength(0);
    });

    it("takes at most 20,000 of each mailbox, and says that there are more", async () => {
      boxes[A!]!.folders.Junk!.mail = Array.from({ length: 20_001 }, (_, i) => mail(i + 1, { size: 1 }));
      const run = await runPolicy(await savePolicy(owner, null, policy({ emptySpam: true }, { scope: { kind: "mailboxes", ids: [ids[A]!] } }), yes));
      expect(run.summary).toMatchObject({ messages: 20_000, more: 1 });
    }, 30_000);

    it("one at a time, and a problem is told once instead of tried again", async () => {
      boxes[B!]!.password = "fake-other";
      const [x, y] = [await savePolicy(owner, null, policy({ emptySpam: true }, { name: "X" }), yes), await savePolicy(owner, null, policy({ emptySpam: true }, { name: "Y" }), yes)];
      for (const id of [x, y]) await due(id);
      await Promise.all([startDue(ws.workspace.id), startDue(ws.workspace.id)]);
      expect(await db.$count(cleanupRuns, eq(cleanupRuns.workspaceId, ws.workspace.id))).toBe(1);
      await drain();
      const runs = await policyRuns(owner);
      expect(runs.map((r) => [r.who, r.state, r.summary!.failed])).toEqual([["Y", "done", 1], ["X", "done", 1]]);
      // Once for each run.
      expect(servers[1]!.seen.filter((l) => l.includes("LOGIN"))).toHaveLength(2);
    });

    it("sends the summary to the Owners and Admins, without anything secret", async () => {
      const spies = (["log", "error", "warn", "info"] as const).map((k) => vi.spyOn(console, k));
      const [admin, dev] = [await ws.add("admin"), await ws.add("developer")];
      boxes[B!]!.password = "fake-other";
      const id = await savePolicy(owner, null, policy({ emptySpam: true, olderMonths: 24, from: "shop" }), yes);
      for (let i = 0; i < 2; i++) await runPolicy(id);
      const news = await db.select().from(events).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.type, "vault.policy_run"))).orderBy(asc(events.createdAt));
      const [dry, real] = news.map((n) => renderEvent("vault", { ...n, site: null }, "UTC"));
      expect(dry).toMatchObject({ title: "🟡 Weekly cleanup (dry run): 6 messages, 26 MB would go on 2 mailboxes", lines: expect.arrayContaining(["Nothing was changed: this run only looked."]) });
      expect(real!.title).toBe("🟡 Weekly cleanup: 6 messages, 6 MB freed on 2 mailboxes");
      expect(real!.lines).toEqual(expect.arrayContaining([expect.stringContaining("20 MB was moved to Trash"), expect.stringContaining(`Didn't work: ${B}: Wrong username or password`)]));
      const told = (await db.select().from(inboxItems).where(and(eq(inboxItems.workspaceId, ws.workspace.id), eq(inboxItems.kind, "vault.policy_run")))).map((i) => i.userId);
      const mails = (await db.select().from(notifications).where(and(eq(notifications.eventId, news[1]!.id), eq(notifications.channel, "email")))).map((m) => m.recipient).sort();
      expect([new Set(told), mails]).toEqual([new Set([owner.id, admin.user.id]), [owner.email, admin.user.email].sort()]);
      expect(told).not.toContain(dev.user.id);
      // No news for the sites every week.
      expect(await db.$count(events, and(eq(events.workspaceId, ws.workspace.id), eq(events.type, "vault.site_cleaned")))).toBe(0);
      const history = await listVaultEvents(owner, { itemId: ids[A]! });
      expect(history[0]).toMatchObject({ actor: "Policy “Weekly spam”", action: "cleanup" });
      const log = await db.select().from(activityLog).where(eq(activityLog.workspaceId, ws.workspace.id));
      expect(log.map((l) => l.action)).toEqual(expect.arrayContaining(["cleanup_policy.create", "mailbox.run_dry", "mailbox.run"]));
      const kept = JSON.stringify([log, news, history, await policyRuns(owner), spies.map((s) => s.mock.calls)]);
      for (const secret of [PASSWORD, "fake-other", "Old and big", "shop"]) expect(kept).not.toContain(secret);
      for (const s of spies) s.mockRestore();
    });

    it("can do what whoever saved it can do, and stops with them", async () => {
      const admin = await ws.add("admin");
      await setItemAccess(owner, { type: "mailbox", id: ids[A]! }, { userIds: [admin.user.id], teamIds: [] });
      const id = await savePolicy(admin.ctx, null, policy({ emptySpam: true }), yes);
      const run = await runPolicy(id);
      expect([run.rows.map((x) => x.address), run.skipped.map((s) => s.why)]).toEqual([[A], Array(2).fill("Who saved the policy wasn't given this mailbox.")]);
      await db.delete(rolePermissions).where(and(eq(rolePermissions.roleId, admin.member.roleId), eq(rolePermissions.permission, "vault.cleanup")));
      expect(await runPolicy(id)).toMatchObject({ state: "failed", error: expect.stringContaining("switched off") });
      expect(await listPolicies(owner)).toMatchObject([{ enabled: false, nextAt: null }]);
      expect(uids(A!, "Junk")).toEqual([11, 12]);
      await switchPolicy(owner, id, true, yes);
      expect((await runPolicy(id)).rows).toHaveLength(3);
    });

    it("needs the permission everywhere and the password, and off means off", async () => {
      await expect(savePolicy((await ws.add("developer")).ctx, null, policy({ emptySpam: true }), yes)).rejects.toThrow("permission");
      await expect(savePolicy(owner, null, policy({ emptySpam: true }), { confirmed: false })).rejects.toThrow("Confirm your password");
      await expect(savePolicy(owner, null, policy({ emptySpam: true }, { scope: { kind: "sites", ids: [crypto.randomUUID()] } }), yes)).rejects.toThrow("isn't there any more");
      const id = await savePolicy(owner, null, policy({ emptySpam: true }), yes);
      await runPolicy(id);
      await due(id);
      await startDue(ws.workspace.id);
      await switchPolicy(owner, id, false, { confirmed: false });
      await drain();
      expect([(await policyRuns(owner))[0]!.state, uids(A!, "Junk")]).toEqual(["cancelled", [11, 12]]);
      await expect(switchPolicy(owner, id, true, { confirmed: false })).rejects.toThrow("Confirm your password");
      await deletePolicy(owner, id);
      expect([await listPolicies(owner), (await policyRuns(owner)).length]).toEqual([[], 2]);
    });

    it("each mailbox says which ones reach it, and how the last time went", async () => {
      await savePolicy(owner, null, policy({ emptySpam: true }, { scope: { kind: "sites", ids: [two.id] }, name: "Only two" }), yes);
      const list = [{ id: ids[A]!, siteId: one.id }, { id: ids[C]!, siteId: two.id }];
      expect(await policiesOf(db, owner, list)).toMatchObject({ [ids[A]!]: [], [ids[C]!]: [{ name: "Only two", onlyLooks: true, last: null }] });
      await runPolicy((await listPolicies(owner))[0]!.id);
      expect((await policiesOf(db, owner, list))[ids[C]!]).toMatchObject([{ onlyLooks: false, last: { dry: true, messages: 2, problem: null } }]);
    });
  });
});
