import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { activityLog } from "@/core/activity/schema";
import { loadCurrentUser } from "@/core/auth/context";
import { db } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { readFileStream } from "@/core/files/store";
import { inboxItems } from "@/core/inbox/schema";
import { listening, stopListening, listen } from "@/core/live/hub";
import { signal } from "@/core/live/signal";
import { liveStream, type LiveEvent, type LiveSources } from "@/core/live/stream";
import type { CurrentUser } from "@/core/permissions/can";
import { rolePermissions } from "@/core/permissions/schema";
import { siteAccess } from "@/core/sites/schema";
import { setSiteArchived } from "@/core/sites/service";
import { users, workspaceMembers } from "@/core/users/schema";
import { looksSecret } from "@/modules/chat/constants";
import { getChatFile, uploadChatFile } from "@/modules/chat/files";
import { chatLive } from "@/modules/chat/live";
import { chatAttachments, chatMessages } from "@/modules/chat/schema";
import { addNote, changesAfter, deleteMessage, editMessage, getMessage, listChannels, listMessages, markChannelRead, react, searchMessages, sendMessage, tellTyping, unreadByChannel } from "@/modules/chat/service";
import { mayDo as mayTicket } from "@/modules/tickets/access";
import { copyToTicket, getFile } from "@/modules/tickets/files";
import { createTicket, getTicket, replyToTicket } from "@/modules/tickets/service";
import { addSite, reload, setupWorkspace } from "./helpers";

let ws: Awaited<ReturnType<typeof setupWorkspace>>;
let owner: CurrentUser;
let dev: CurrentUser;
/** Someone who only sees one site, with the chat allowed for their role. */
let limited: CurrentUser;
let [mine, other]: { id: string }[] = [];
const say = (u: CurrentUser, siteId: string | null, body: string, extra = {}) => sendMessage(u, siteId, { body, ...extra });

beforeEach(async () => {
  ws = await setupWorkspace();
  owner = ws.owner.ctx;
  [mine, other] = [await addSite(owner, "one.example.com"), await addSite(owner, "two.example.com")];
  dev = (await ws.add("developer")).ctx;
  await db.update(users).set({ name: "Rahma Ali" }).where(eq(users.id, dev.id));
  dev = await reload(dev);
  const client = await ws.add("client");
  await db.insert(rolePermissions).values(["chat.read", "chat.write"].map((permission) => ({ workspaceId: ws.workspace.id, roleId: client.ctx.role.id, permission })));
  await db.insert(siteAccess).values({ workspaceId: ws.workspace.id, siteId: mine!.id, userId: client.user.id });
  limited = await reload(client.ctx);
});

describe("channels", () => {
  it("are General and one for each site, for people who see that site", async () => {
    expect((await listChannels(dev)).general).toBe(true);
    const seen = await listChannels(limited);
    expect(seen.general).toBe(false);
    expect(seen.sites.map((s) => s.id)).toEqual([mine!.id]);
    await say(owner, null, "general");
    await say(owner, other!.id, "two");
    await say(limited, mine!.id, "one");
    for (const id of [null, other!.id]) {
      await expect(listMessages(limited, id)).rejects.toThrow("not found");
      await expect(say(limited, id, "x")).rejects.toThrow("not found");
      await expect(searchMessages(limited, id, "two")).rejects.toThrow("not found");
      await expect(markChannelRead(limited, id, 1)).rejects.toThrow("not found");
    }
    expect((await changesAfter(limited, 0)).messages.map((m) => m.body)).toEqual(["one"]);
    // The site with the last message first.
    expect((await listChannels(owner)).sites.map((s) => s.id)).toEqual([mine!.id, other!.id]);
    const stranger = (await setupWorkspace()).owner.ctx;
    await expect(listMessages(stranger, mine!.id)).rejects.toThrow("not found");
    expect((await changesAfter(stranger, 0)).messages).toEqual([]);
    // Without the permission there is no chat, whatever the sites.
    const client = (await setupWorkspace());
    await expect(listChannels((await client.add("client")).ctx)).rejects.toThrow();
    await setSiteArchived(owner, other!.id, true);
    await expect(listMessages(owner, other!.id)).rejects.toThrow("not found");
  });
});

describe("messages", () => {
  it("come in pages, with what they answer", async () => {
    for (let i = 1; i <= 60; i++) await say(owner, mine!.id, `number ${i}`);
    const last = await listMessages(dev, mine!.id);
    expect([last.messages.length, last.messages.at(-1)!.body, last.hasOlder, last.hasNewer]).toEqual([50, "number 60", true, false]);
    const first = await listMessages(dev, mine!.id, { before: last.messages[0]!.seq });
    expect([first.messages.map((m) => m.body).join(), first.hasOlder]).toEqual([Array.from({ length: 10 }, (_, i) => `number ${i + 1}`).join(), false]);
    const middle = await listMessages(dev, mine!.id, { around: first.messages[4]!.seq });
    expect(middle.messages.some((m) => m.seq === first.messages[4]!.seq)).toBe(true);
    expect([middle.hasOlder, middle.hasNewer]).toEqual([false, true]);
    expect((await listMessages(dev, mine!.id, { after: middle.messages.at(-1)!.seq })).messages[0]!.seq).toBeGreaterThan(middle.messages.at(-1)!.seq);
    const answer = await say(dev, mine!.id, "yes", { replyToId: last.messages[0]!.id });
    expect(answer.replyTo).toMatchObject({ text: last.messages[0]!.body, seq: last.messages[0]!.seq });
    await expect(say(dev, other!.id, "yes", { replyToId: last.messages[0]!.id })).rejects.toThrow("isn't here");
    await expect(say(dev, mine!.id, "  ")).rejects.toThrow();
  });

  it("are found by their words, not by signs of the database", async () => {
    await say(owner, null, "The 100% discount_code is ready");
    await say(owner, null, "Nothing here");
    expect((await searchMessages(dev, null, "DISCOUNT ready")).map((m) => m.body)).toEqual(["The 100% discount_code is ready"]);
    expect(await searchMessages(dev, null, "100%")).toHaveLength(1);
    expect(await searchMessages(dev, null, "%")).toHaveLength(1);
    expect(await searchMessages(dev, null, " ")).toEqual([]);
  });

  it("are changed and deleted only by who wrote them", async () => {
    const m = await say(dev, mine!.id, "secret plan");
    await db.insert(chatAttachments).values({ workspaceId: ws.workspace.id, messageId: m.id, fileName: "a.png", mime: "image/png", size: 1, storageKey: `${ws.workspace.id}/2026-01/${crypto.randomUUID()}`, uploadedBy: dev.id });
    const [file] = await db.select().from(chatAttachments).where(eq(chatAttachments.messageId, m.id));
    expect([!!(await getChatFile(limited, file!.id)), !!(await getChatFile((await setupWorkspace()).owner.ctx, file!.id))]).toEqual([true, false]);
    await expect(editMessage(owner, m.id, "x")).rejects.toThrow("your own");
    await expect(deleteMessage(owner, m.id)).rejects.toThrow("your own");
    await editMessage(dev, m.id, "public plan");
    expect((await listMessages(owner, mine!.id)).messages[0]).toMatchObject({ body: "public plan", edited: true });
    await deleteMessage(dev, m.id);
    expect((await listMessages(owner, mine!.id)).messages[0]).toMatchObject({ body: "", deleted: true, files: [] });
    expect(await getChatFile(dev, file!.id)).toBeNull();
    await expect(editMessage(dev, m.id, "back")).rejects.toThrow("isn't here");
    // That it happened is written down, what it said is not.
    const log = await db.select().from(activityLog).where(and(eq(activityLog.workspaceId, ws.workspace.id), eq(activityLog.targetType, "chat_message")));
    expect(log.map((l) => l.action).sort()).toEqual(["chat.delete", "chat.edit"]);
    expect(JSON.stringify(log)).not.toContain("plan");
  });

  it("get reactions, one of each kind from a person", async () => {
    const m = await say(dev, null, "done");
    await react(owner, m.id, "👍");
    await react(dev, m.id, "👍");
    await react(owner, m.id, "🎉");
    await react(owner, m.id, "🎉");
    expect((await listMessages(owner, null)).messages[0]!.reactions).toMatchObject([{ emoji: "👍", mine: true, names: { length: 2 } }]);
    await expect(react(owner, m.id, "x")).rejects.toThrow();
  });

  it("with a password in them are noticed", () => {
    for (const t of ["Password: abc123", "the pass word is: x1", "PWD:abc", "Şifre: abc", "كلمة المرور: abc", "كلمة السر : 123", "باسورد: 1", "Username: a\nPassword: b", "otpauth://totp/x?secret=A"]) expect([t, looksSecret(t)]).toEqual([t, true]);
    for (const t of ["I changed the password", "Password: use the one from yesterday", "Password: ••••••", "bypass: yes", "the password is in Accounts", "Password:"]) expect([t, looksSecret(t)]).toEqual([t, false]);
  });
});

describe("a ticket from a message", () => {
  it("links back, takes a copy of the files, and is said in the channel", async () => {
    const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const up = await uploadChatFile(dev, "logo.png", new Blob([png]).stream() as never);
    const m = await say(dev, mine!.id, "Please change the logo", { files: [up.id] });
    await expect(getMessage((await setupWorkspace()).owner.ctx, m.id)).rejects.toThrow("isn't here");
    const { files } = await getMessage(limited, m.id);
    const copy = await copyToTicket(owner, files[0]!);
    const links = [{ kind: "chat", refId: m.id, title: "Chat message in one.example.com", href: `/chat/${mine!.id}?m=${m.seq}` }];
    // Nothing is left behind when one part fails.
    await expect(createTicket(owner, { type: "design", title: "Logo", siteId: mine!.id }, { links, also: () => Promise.reject(new Error("no")) })).rejects.toThrow("no");
    const t = await createTicket(owner, { type: "design", title: "Logo", siteId: mine!.id, files: [copy.id] }, { links, also: (tx, ticket) => addNote(tx, owner, mine!.id, `opened ticket #${ticket.number} from a message`, m.id) });
    const view = await getTicket(owner, t.number);
    expect(view.links).toMatchObject([{ kind: "chat", href: links[0]!.href }]);
    // Deleting the message leaves the ticket whole.
    await deleteMessage(dev, m.id);
    const file = await getFile(owner, view.files[0]!.id);
    expect(await new Response(await readFileStream(file!.storageKey)).arrayBuffer()).toHaveProperty("byteLength", png.length);
    const last = (await listMessages(dev, mine!.id)).messages.at(-1)!;
    expect(last).toMatchObject({ kind: "note", body: `opened ticket #${t.number} from a message`, replyTo: { text: null } });
    // A note is not something to read.
    expect(await unreadByChannel(dev)).toEqual({});
  });
});

describe("unread and mentions", () => {
  it("counts what others wrote since the last time", async () => {
    await say(owner, null, "before");
    // Someone new starts with nothing to read.
    const late = (await ws.add("developer")).ctx;
    expect(await unreadByChannel(late)).toEqual({});
    const a = await say(owner, mine!.id, "a");
    await say(owner, mine!.id, "b");
    await say(dev, null, "mine");
    expect(await unreadByChannel(owner)).toEqual({ general: 1 });
    expect(await unreadByChannel(limited)).toEqual({ [mine!.id]: 2 });
    await markChannelRead(limited, mine!.id, a.seq);
    expect(await unreadByChannel(limited)).toEqual({ [mine!.id]: 1 });
    await markChannelRead(limited, mine!.id, 1_000_000);
    // Reading never goes back, and never ahead of what is written.
    await markChannelRead(limited, mine!.id, 1);
    expect(await unreadByChannel(limited)).toEqual({});
    await say(owner, mine!.id, "c");
    expect(await unreadByChannel(limited)).toEqual({ [mine!.id]: 1 });
  });

  const waiting = () => db.select({ to: notifications.recipient, at: notifications.nextAttemptAt }).from(notifications).innerJoin(events, eq(events.id, notifications.eventId)).where(and(eq(events.workspaceId, ws.workspace.id), eq(events.type, "chat.mentioned")));
  const inbox = (u: CurrentUser) => db.select().from(inboxItems).where(and(eq(inboxItems.userId, u.id), eq(inboxItems.category, "chat")));

  it("tells who is mentioned at once, and by email only when they didn't read it", async () => {
    const m = await say(owner, mine!.id, "@Rahma Ali can you look?");
    expect(await inbox(dev)).toMatchObject([{ kind: "mention", severity: "info", href: `/chat/${mine!.id}?m=${m.seq}`, readAt: null }]);
    const [email] = await waiting();
    expect(email!.to).toBe(dev.email.toLowerCase());
    const minutes = (email!.at!.getTime() - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(14);
    expect(minutes).toBeLessThan(16);
    // Another channel doesn't count.
    await markChannelRead(dev, null, m.seq);
    expect(await waiting()).toHaveLength(1);
    await markChannelRead(dev, mine!.id, m.seq);
    expect(await waiting()).toHaveLength(0);
    expect((await inbox(dev))[0]!.readAt).not.toBeNull();
  });

  it("only tells people of the channel, and a deleted message says nothing any more", async () => {
    await db.update(users).set({ name: "Client Person" }).where(eq(users.id, limited.id));
    await say(owner, null, "@Client Person hello");
    expect(await inbox(limited)).toHaveLength(0);
    const m = await say(owner, null, "@Rahma Ali the code is 42");
    await editMessage(owner, m.id, "@Rahma Ali the code is 43");
    expect(await inbox(dev)).toHaveLength(1);
    await deleteMessage(owner, m.id);
    expect(await waiting()).toHaveLength(0);
    expect(JSON.stringify([await inbox(dev), await db.select().from(events).where(eq(events.workspaceId, ws.workspace.id))])).not.toContain("the code is");
  });
});

describe("the live stream", () => {
  beforeAll(async () => {
    listen(() => {});
    await listening();
  });
  afterAll(stopListening);

  const sources: LiveSources = { ...chatLive, about: (u, s) => (s.t === "inbox" ? { event: "inbox", data: {} } : s.t === "ticket" ? (mayTicket(u, "read", s.site) ? { event: "ticket", data: { number: s.number } } : null) : chatLive.typing(u, s)) };
  type Heard = LiveEvent & { id?: number };
  function connect(user: CurrentUser, after: number | null = null) {
    const abort = new AbortController();
    const reader = liveStream({ load: () => loadCurrentUser(user.id), first: user, after, sources, signal: abort.signal }).getReader();
    const heard: Heard[] = [];
    let ended = false;
    void (async () => {
      let text = "";
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return void (ended = true);
        text += new TextDecoder().decode(value);
        for (let end; (end = text.indexOf("\n\n")) >= 0; text = text.slice(end + 2)) {
          const line = (name: string) => text.slice(0, end).split("\n").find((l) => l.startsWith(`${name}: `))?.slice(name.length + 2);
          if (line("event")) heard.push({ event: line("event")!, data: JSON.parse(line("data")!), id: line("id") ? Number(line("id")) : undefined });
        }
      }
    })();
    const until = async (ok: () => boolean) => {
      for (let i = 0; i < 150 && !ok(); i++) await new Promise((r) => setTimeout(r, 20));
      expect(ok()).toBe(true);
    };
    const bodies = () => heard.filter((e) => e.event === "chat").map((e) => (e.data as { body: string }).body);
    return { heard, bodies, until, close: () => abort.abort(), ended: () => ended, lastId: () => heard.filter((e) => e.id !== undefined).at(-1)!.id! };
  }
  const quiet = () => new Promise((r) => setTimeout(r, 150));

  it("brings messages to the people of the channel, and goes on without loss or doubles", async () => {
    const [a, b] = [connect(dev), connect(limited)];
    await a.until(() => a.heard.some((e) => e.event === "unread"));
    await b.until(() => b.heard.some((e) => e.event === "unread"));
    await say(owner, mine!.id, "to both");
    await say(owner, other!.id, "to one");
    await a.until(() => a.bodies().length === 2);
    await b.until(() => b.bodies().length === 1);
    expect([a.bodies(), b.bodies()]).toEqual([["to both", "to one"], ["to both"]]);
    expect(a.heard.filter((e) => e.event === "unread").at(-1)!.data).toEqual({ [mine!.id]: 1, [other!.id]: 1 });
    a.close();
    b.close();
    await a.until(a.ended);
    // While nobody listens: many at once, and one that changes.
    const sent = await Promise.all(Array.from({ length: 12 }, (_, i) => say(owner, mine!.id, `m${i}`)));
    await editMessage(owner, sent[0]!.id, "m0 changed");
    const again = connect(dev, a.lastId());
    await again.until(() => again.bodies().length === 12);
    await say(owner, null, "after");
    await again.until(() => again.bodies().length === 13);
    await quiet();
    expect(again.bodies()).toHaveLength(13);
    expect(new Set(again.bodies())).toEqual(new Set([...Array.from({ length: 11 }, (_, i) => `m${i + 1}`), "m0 changed", "after"]));
    const ids = again.heard.filter((e) => e.event === "chat").map((e) => e.id!);
    expect(ids).toEqual([...ids].sort((x, y) => x - y));
    again.close();
  });

  it("never shows a change before an earlier one, also when many write at the same time", async () => {
    const c = connect(dev);
    await c.until(() => c.heard.some((e) => e.event === "unread"));
    await Promise.all(Array.from({ length: 30 }, (_, i) => say(i % 2 ? owner : limited, mine!.id, `p${i}`)));
    await c.until(() => c.bodies().length === 30);
    expect(new Set(c.bodies()).size).toBe(30);
    c.close();
  });

  it("stops for someone who may not see it any more", async () => {
    const c = connect(limited);
    await c.until(() => c.heard.some((e) => e.event === "unread"));
    await db.delete(siteAccess).where(eq(siteAccess.userId, limited.id));
    await say(owner, mine!.id, "not for you");
    await quiet();
    expect(c.bodies()).toEqual([]);
    await db.update(workspaceMembers).set({ status: "disabled" }).where(eq(workspaceMembers.userId, limited.id));
    await say(owner, mine!.id, "gone");
    await c.until(c.ended);
    expect(c.bodies()).toEqual([]);
  });

  it("carries typing, who is online, the bell and tickets, each to who may know", async () => {
    const [a, b] = [connect(dev), connect(limited)];
    await a.until(() => a.heard.some((e) => e.event === "online" && (e.data as unknown[]).length === 2));
    await tellTyping(owner, null);
    await tellTyping(owner, mine!.id);
    await tellTyping(dev, mine!.id);
    const t = await createTicket(owner, { type: "other", title: "Fix", siteId: other!.id, assigneeId: dev.id });
    await replyToTicket(owner, t.number, { body: "hello" });
    await a.until(() => a.heard.some((e) => e.event === "ticket") && a.heard.some((e) => e.event === "inbox"));
    await quiet();
    const typing = (c: typeof a) => c.heard.filter((e) => e.event === "typing").map((e) => (e.data as { channel: string }).channel);
    expect(typing(a)).toEqual(["general", mine!.id]);
    expect(typing(b)).toEqual([mine!.id, mine!.id]);
    expect(b.heard.filter((e) => e.event === "ticket" || e.event === "inbox")).toEqual([]);
    await expect(tellTyping(limited, null)).rejects.toThrow();
    a.close();
    b.close();
  });

  it("asks for a new page when far too much was missed", async () => {
    const c = connect(dev);
    await c.until(() => c.heard.some((e) => e.event === "unread"));
    const at = c.lastId();
    c.close();
    const base = { workspaceId: ws.workspace.id, siteId: null, authorId: owner.id, body: "bulk" };
    const first = await say(owner, null, "one");
    await db.insert(chatMessages).values(Array.from({ length: 205 }, (_, i) => ({ ...base, seq: -i - 1, rev: first.rev })));
    const again = connect(dev, at);
    await again.until(() => again.heard.some((e) => e.event === "reset"));
    expect(again.bodies()).toEqual([]);
    again.close();
    await signal(db, { w: ws.workspace.id, t: "chat" });
  });
});
