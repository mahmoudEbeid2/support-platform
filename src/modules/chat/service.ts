import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { events, notifications } from "@/core/events/schema";
import { emitEvent, heldUntil, type Recipient } from "@/core/events/service";
import { MAX_FILES } from "@/core/files/limits";
import { removeFile } from "@/core/files/store";
import { inboxItems } from "@/core/inbox/schema";
import { addToInbox } from "@/core/inbox/service";
import { signal } from "@/core/live/signal";
import { routeNews } from "@/core/notifications/rules/route";
import { can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { pushRecipients } from "@/core/push/devices";
import { peopleWho, type Member } from "@/core/recipients/people";
import { emailConfigured } from "@/core/settings/sending";
import { iconSrc } from "@/core/sites/icons";
import { siteIcons, sites } from "@/core/sites/schema";
import { findMentions } from "@/core/text/mentions";
import { users, workspaceMembers } from "@/core/users/schema";
import { uuid } from "@/core/validation";
import { findChannel, mayDo, messageScope, type Channel } from "./access";
import { previewOf } from "./preview";
import { channelKey, EMAIL_AFTER_MINUTES, GENERAL, MAX_MESSAGE, messagePath, PAGE, PUSH_AFTER_SECONDS, REACTIONS } from "./constants";
import { chatAttachments, chatCounters, chatMessages, chatReactions, chatReads } from "./schema";

type Row = typeof chatMessages.$inferSelect;
const NAME = sql<string>`coalesce(nullif(${users.name}, ''), ${users.email})`;
const ofChannel = (siteId: string | null) => (siteId ? eq(chatMessages.siteId, siteId) : isNull(chatMessages.siteId));

/* ---------- Reading ---------- */

/** What people see of messages, also in the live stream. Deleted ones keep their place and nothing else. */
async function views(ex: Executor, user: CurrentUser, rows: Row[]) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const replyIds = [...new Set(rows.flatMap((r) => r.replyToId ?? []))];
  const [replies, files, reactions] = await Promise.all([
    replyIds.length ? ex.select({ id: chatMessages.id, seq: chatMessages.seq, authorId: chatMessages.authorId, body: chatMessages.body, deletedAt: chatMessages.deletedAt }).from(chatMessages).where(inArray(chatMessages.id, replyIds)) : [],
    ex.select({ id: chatAttachments.id, messageId: chatAttachments.messageId, fileName: chatAttachments.fileName, mime: chatAttachments.mime, size: chatAttachments.size }).from(chatAttachments).where(inArray(chatAttachments.messageId, ids)).orderBy(asc(chatAttachments.createdAt)),
    ex.select({ messageId: chatReactions.messageId, emoji: chatReactions.emoji, userId: chatReactions.userId, name: NAME }).from(chatReactions).innerJoin(users, eq(users.id, chatReactions.userId)).where(inArray(chatReactions.messageId, ids)).orderBy(asc(chatReactions.createdAt)),
  ]);
  const authorIds = [...new Set([...rows, ...replies].map((r) => r.authorId))];
  const names = new Map((await ex.select({ id: users.id, name: NAME }).from(users).where(inArray(users.id, authorIds))).map((u) => [u.id, u.name]));
  return rows.map((r) => {
    const reply = replies.find((x) => x.id === r.replyToId);
    const mine = r.authorId === user.id;
    const deleted = !!r.deletedAt;
    // The title of a ticket is only for people who may open it.
    const card = r.data?.type === "ticket" && !(r.siteId ? can(user, "tickets.read", { siteId: r.siteId }) : canEverywhere(user, "tickets.read")) ? { ...r.data, title: "" } : r.data;
    const of = reactions.filter((x) => x.messageId === r.id);
    return {
      id: r.id, channel: channelKey(r.siteId), seq: r.seq, rev: r.rev, kind: r.kind, at: r.createdAt.toISOString(),
      author: { id: r.authorId, name: names.get(r.authorId)! }, mine, body: r.body, data: card, edited: !!r.editedAt, deleted,
      replyTo: reply ? { seq: reply.seq, name: names.get(reply.authorId)!, text: reply.deletedAt ? null : reply.body.replace(/\s+/g, " ").slice(0, 140) } : null,
      files: files.filter((f) => f.messageId === r.id).map(({ id, fileName, mime, size }) => ({ id, fileName, mime, size })),
      reactions: deleted ? [] : [...new Set(of.map((x) => x.emoji))].map((emoji) => {
        const who = of.filter((x) => x.emoji === emoji);
        return { emoji, names: who.map((x) => x.name), mine: who.some((x) => x.userId === user.id) };
      }),
    };
  });
}
export type MessageView = Awaited<ReturnType<typeof views>>[number];

const lastRev = async (ex: Executor, workspaceId: string) => (await ex.select({ last: chatCounters.last }).from(chatCounters).where(eq(chatCounters.workspaceId, workspaceId)))[0]?.last ?? 0;

/** One screen of a channel: the newest, those before `before`, or those around `around`. */
export async function listMessages(user: CurrentUser, siteId: string | null, o: { before?: number; around?: number; after?: number } = {}) {
  await findChannel(db, user, siteId);
  // First, so that whatever comes later is found again by the stream.
  const rev = await lastRev(db, user.workspace.id);
  const here = and(messageScope(user), ofChannel(siteId));
  const older = (max: number | undefined, take: number) => db.select().from(chatMessages).where(and(here, max === undefined ? undefined : lt(chatMessages.seq, max))).orderBy(desc(chatMessages.seq)).limit(take + 1);
  const newer = (min: number, take: number) => db.select().from(chatMessages).where(and(here, gte(chatMessages.seq, min))).orderBy(asc(chatMessages.seq)).limit(take + 1);
  let [before, after]: [Row[], Row[]] = [[], []];
  let [hasOlder, hasNewer] = [true, false];
  if (o.after !== undefined) after = await newer(o.after + 1, PAGE);
  else if (o.around !== undefined) [before, after] = await Promise.all([older(o.around, PAGE / 2), newer(o.around, PAGE / 2)]);
  else before = await older(o.before, PAGE);
  const [takeOld, takeNew] = o.around !== undefined ? [PAGE / 2, PAGE / 2] : [PAGE, PAGE];
  if (o.after === undefined) hasOlder = before.length > takeOld;
  hasNewer = after.length > takeNew;
  const rows = [...before.slice(0, takeOld).reverse(), ...after.slice(0, takeNew)];
  return { messages: await views(db, user, rows), hasOlder, hasNewer, rev };
}

/** For the live stream: what changed after `after`, in order. */
const MAX_CHANGES = 200;
export async function changesAfter(user: CurrentUser, after: number, siteId?: string | null) {
  const cursor = await lastRev(db, user.workspace.id);
  if (after >= cursor) return { cursor, messages: [], reset: false };
  const rows = await db
    .select()
    .from(chatMessages)
    .where(and(messageScope(user), siteId === undefined ? undefined : ofChannel(siteId), gt(chatMessages.rev, after), lte(chatMessages.rev, cursor)))
    .orderBy(asc(chatMessages.rev))
    .limit(MAX_CHANGES + 1);
  if (rows.length > MAX_CHANGES) return { cursor, messages: [], reset: true };
  return { cursor, messages: await views(db, user, rows), reset: false };
}
export const currentRev = (user: CurrentUser) => lastRev(db, user.workspace.id);

/** By channel, without those that have none: how many, and which one was the first. */
async function unreadOf(user: CurrentUser) {
  const rows = await db
    .select({ siteId: chatMessages.siteId, n: sql<number>`count(*)::int`, first: sql<number>`min(${chatMessages.seq})::int` })
    .from(chatMessages)
    // Someone new doesn't have to catch up on what was said before.
    .innerJoin(workspaceMembers, and(eq(workspaceMembers.workspaceId, chatMessages.workspaceId), eq(workspaceMembers.userId, user.id)))
    .leftJoin(chatReads, and(eq(chatReads.workspaceId, chatMessages.workspaceId), eq(chatReads.userId, user.id), eq(chatReads.channel, sql`coalesce(${chatMessages.siteId}::text, ${GENERAL})`)))
    .where(and(messageScope(user), eq(chatMessages.kind, "message"), isNull(chatMessages.deletedAt), sql`${chatMessages.authorId} <> ${user.id}`, gt(chatMessages.createdAt, workspaceMembers.createdAt), sql`${chatMessages.seq} > coalesce(${chatReads.lastReadSeq}, 0)`))
    .groupBy(chatMessages.siteId);
  return rows.map(({ siteId, ...r }) => ({ channel: channelKey(siteId), ...r }));
}
export const unreadByChannel = async (user: CurrentUser): Promise<Record<string, number>> => Object.fromEntries((await unreadOf(user)).map((r) => [r.channel, r.n]));

/** General and the sites, the ones with the last message first. */
export async function listChannels(user: CurrentUser) {
  if (!can(user, "chat.read")) throw new ForbiddenError();
  const last = db
    .selectDistinctOn([chatMessages.siteId], { siteId: chatMessages.siteId, id: chatMessages.id, at: chatMessages.createdAt })
    .from(chatMessages)
    .where(eq(chatMessages.workspaceId, user.workspace.id))
    .orderBy(chatMessages.siteId, desc(chatMessages.seq))
    .as("last");
  const rows = await db
    .select({ id: sites.id, name: sites.name, domain: sites.domain, icon: siteIcons.version, last: last.id, at: last.at })
    .from(sites)
    .leftJoin(siteIcons, eq(siteIcons.siteId, sites.id))
    .leftJoin(last, eq(last.siteId, sites.id))
    .where(and(siteScope(user), isNull(sites.archivedAt)))
    .orderBy(sql`${last.at} desc nulls last`, asc(sites.name));
  const general = mayDo(user, "read", null);
  const [inGeneral] = general ? await db.select({ id: chatMessages.id }).from(chatMessages).where(and(eq(chatMessages.workspaceId, user.workspace.id), isNull(chatMessages.siteId))).orderBy(desc(chatMessages.seq)).limit(1) : [];
  const ids = [...(inGeneral ? [inGeneral.id] : []), ...rows.flatMap((r) => r.last ?? [])];
  const messages = ids.length ? await views(db, user, await db.select().from(chatMessages).where(inArray(chatMessages.id, ids))) : [];
  const said = (id: string | null | undefined) => { const m = messages.find((x) => x.id === id); return m ? { at: m.at, text: previewOf(m) } : null; };
  return { general, lastInGeneral: said(inGeneral?.id), sites: rows.map(({ icon, last, at: _, ...s }) => ({ ...s, icon: iconSrc(s.id, icon), last: said(last) })) };
}
export type Channels = Awaited<ReturnType<typeof listChannels>>;

export const channelPeople = (ex: Executor, workspaceId: string, siteId: string | null) => peopleWho(ex, workspaceId, "chat.read", siteId);

export async function getChannel(user: CurrentUser, siteId: string | null) {
  const channel = await findChannel(db, user, siteId);
  const [people, unread] = await Promise.all([channelPeople(db, user.workspace.id, siteId), unreadOf(user)]);
  return { ...channel, key: channelKey(siteId), people: people.map(({ id, name }) => ({ id, name })), mayWrite: mayDo(user, "write", siteId), /** Its number in the conversation. */ firstUnread: unread.find((u) => u.channel === channelKey(siteId))?.first ?? null };
}
export type ChannelView = Awaited<ReturnType<typeof getChannel>>;

/** The newest messages with these words. */
export async function searchMessages(user: CurrentUser, siteId: string | null, text: string) {
  await findChannel(db, user, siteId);
  const words = text.trim().slice(0, 200).split(/\s+/).filter(Boolean).slice(0, 10);
  if (!words.length) return [];
  const has = words.map((w) => sql`${chatMessages.body} ilike ${`%${w.replace(/[\\%_]/g, "\\$&")}%`}`);
  const rows = await db.select().from(chatMessages).where(and(messageScope(user), ofChannel(siteId), eq(chatMessages.kind, "message"), isNull(chatMessages.deletedAt), ...has)).orderBy(desc(chatMessages.seq)).limit(50);
  return views(db, user, rows);
}

/** What opens with the channel: a message someone was sent to, or where they stopped reading, or the end. */
export async function openChannel(user: CurrentUser, siteId: string | null, at?: number) {
  const channel = await getChannel(user, siteId);
  let start = await listMessages(user, siteId, at === undefined ? {} : { around: at });
  if (at === undefined && channel.firstUnread !== null && start.hasOlder && start.messages[0]!.seq > channel.firstUnread) start = await listMessages(user, siteId, { around: channel.firstUnread });
  return { channel, start };
}

/** One message with its files, for a ticket that is made from it. */
export async function getMessage(user: CurrentUser, id: string) {
  const [m] = await db.select().from(chatMessages).where(and(eq(chatMessages.id, uuid.parse(id)), messageScope(user), isNull(chatMessages.deletedAt), eq(chatMessages.kind, "message")));
  if (!m) throw new UserError("This message isn't here any more.");
  const [channel, files] = await Promise.all([findChannel(db, user, m.siteId), db.select().from(chatAttachments).where(eq(chatAttachments.messageId, m.id)).orderBy(asc(chatAttachments.createdAt))]);
  return { ...m, channel, files };
}

/* ---------- Writing ---------- */

/** The number of the next change. The others wait until this one is saved. */
export async function nextRev(tx: Tx, workspaceId: string) {
  const [c] = await tx.insert(chatCounters).values({ workspaceId, last: 1 }).onConflictDoUpdate({ target: chatCounters.workspaceId, set: { last: sql`${chatCounters.last} + 1` } }).returning();
  return c!.last;
}

export const messageInput = z
  .object({ body: z.string().trim().max(MAX_MESSAGE, "This message is too long.").default(""), replyToId: uuid.nullable().default(null), files: z.array(uuid).max(MAX_FILES, `At most ${MAX_FILES} files`).default([]) })
  .refine((m) => m.body || m.files.length, "Write something first.");

export async function sendMessage(user: CurrentUser, siteId: string | null, input: z.input<typeof messageInput>) {
  const { body, replyToId, files } = messageInput.parse(input);
  return db.transaction(async (tx) => {
    const channel = await findChannel(tx, user, siteId, "write");
    const workspaceId = user.workspace.id;
    if (replyToId) {
      const [to] = await tx.select({ id: chatMessages.id }).from(chatMessages).where(and(eq(chatMessages.id, replyToId), messageScope(user), ofChannel(siteId)));
      if (!to) throw new UserError("The message you answer isn't here any more.");
    }
    const seq = await nextRev(tx, workspaceId);
    const [row] = await tx.insert(chatMessages).values({ workspaceId, siteId, seq, rev: seq, authorId: user.id, body, replyToId }).returning();
    if (files.length) {
      const done = await tx.update(chatAttachments).set({ messageId: row!.id }).where(and(inArray(chatAttachments.id, files), eq(chatAttachments.workspaceId, workspaceId), eq(chatAttachments.uploadedBy, user.id), isNull(chatAttachments.messageId))).returning({ id: chatAttachments.id });
      if (done.length !== new Set(files).size) throw new UserError("One of the files is not there any more. Add it again.");
    }
    await tellMentioned(tx, user, channel, row!);
    // Whoever answers has read what was said before.
    await saveRead(tx, user, siteId, seq);
    await signal(tx, { w: workspaceId, t: "chat" });
    return (await views(tx, user, [row!]))[0]!;
  });
}

export const tellChat = (tx: Tx, workspaceId: string) => signal(tx, { w: workspaceId, t: "chat" });
/** Written by the app in the name of someone, for example about a ticket they made. */
export async function addNote(tx: Tx, note: Pick<typeof chatMessages.$inferInsert, "workspaceId" | "authorId" | "siteId" | "body" | "data" | "replyToId">) {
  const seq = await nextRev(tx, note.workspaceId);
  const [row] = await tx.insert(chatMessages).values({ ...note, seq, rev: seq, kind: "note" }).returning({ id: chatMessages.id });
  await tellChat(tx, note.workspaceId);
  return { id: row!.id, seq };
}

/** In the app at once. By email only when they didn't read it after a while. */
async function tellMentioned(tx: Tx, user: CurrentUser, channel: Channel, m: Row, before: string[] = []) {
  if (!m.body.includes("@")) return;
  const people: Member[] = await channelPeople(tx, m.workspaceId, m.siteId);
  const mentionedIds = findMentions(m.body, people).filter((id) => id !== user.id && !before.includes(id));
  if (!mentionedIds.length) return;
  const to = await routeNews(tx, { workspaceId: m.workspaceId, siteId: m.siteId, permission: "chat.read", kind: "chat.mention", severity: "info", except: user.id, mentionedIds });
  const who = user.name || user.email;
  const text = m.body.replace(/\s+/g, " ").slice(0, 300);
  await addToInbox(tx, to.inApp.map((p) => ({
    workspaceId: m.workspaceId, userId: p.id, permission: "chat.read", siteId: m.siteId, kind: "mention", category: "chat" as const, severity: "info" as const,
    title: `${who} mentioned you in ${channel.name}`, body: text.slice(0, 140), href: messagePath(m.siteId, m.seq), subjectId: m.id,
  })));
  const recipients: Recipient[] = [...((await emailConfigured(m.workspaceId)) ? to.emails.map((recipient) => ({ channel: "email" as const, recipient })) : []), ...to.chats.map((recipient) => ({ channel: "telegram" as const, recipient }))];
  const held = await heldUntil(tx, m.workspaceId, "info");
  const mention = (to: Recipient[], seconds: number) => to.length > 0 && emitEvent(tx, {
    workspaceId: m.workspaceId, module: "chat", type: "chat.mentioned", dedupeKey: `chat.mentioned:${crypto.randomUUID()}`,
    payload: { messageId: m.id, siteId: m.siteId, channel: channel.name, who, text, seq: m.seq },
    to, sendAt: new Date(Date.now() + seconds * 1000), held,
  });
  await mention(recipients, EMAIL_AFTER_MINUTES * 60);
  // Whoever has the channel open reads it before that, and then nothing is sent.
  await mention(await pushRecipients(tx, m.workspaceId, to.pushes), PUSH_AFTER_SECONDS);
}

/** The emails about these messages that didn't go out yet. */
async function dropWaiting(tx: Tx, workspaceId: string, messages: ReturnType<typeof sql>, recipients?: string[]) {
  const waiting = tx.select({ id: notifications.id }).from(notifications).innerJoin(events, eq(events.id, notifications.eventId)).where(and(
    eq(notifications.workspaceId, workspaceId), eq(events.type, "chat.mentioned"), eq(notifications.status, "pending"), eq(notifications.attempts, 0), messages,
    recipients ? inArray(notifications.recipient, recipients) : undefined,
  ));
  await tx.delete(notifications).where(inArray(notifications.id, waiting));
}

async function saveRead(tx: Tx, user: CurrentUser, siteId: string | null, seq: number) {
  const [workspaceId, channel] = [user.workspace.id, channelKey(siteId)];
  const moved = await tx
    .insert(chatReads)
    .values({ workspaceId, userId: user.id, channel, lastReadSeq: seq })
    .onConflictDoUpdate({ target: [chatReads.workspaceId, chatReads.userId, chatReads.channel], set: { lastReadSeq: seq, updatedAt: new Date() }, setWhere: lt(chatReads.lastReadSeq, seq) })
    .returning();
  if (!moved.length) return;
  const read = tx.select({ id: chatMessages.id }).from(chatMessages).where(and(eq(chatMessages.workspaceId, workspaceId), ofChannel(siteId), lte(chatMessages.seq, seq)));
  const seen = await tx.update(inboxItems).set({ readAt: new Date() }).where(and(eq(inboxItems.workspaceId, workspaceId), eq(inboxItems.userId, user.id), eq(inboxItems.category, "chat"), isNull(inboxItems.readAt), inArray(inboxItems.subjectId, read))).returning({ id: inboxItems.id });
  const [me] = await tx.select({ chat: users.telegramChatId }).from(users).where(eq(users.id, user.id));
  await dropWaiting(tx, workspaceId, sql`${events.payload}->>'siteId' is not distinct from ${siteId} and (${events.payload}->>'seq')::bigint <= ${seq}`, [user.email.toLowerCase(), ...(me?.chat ? [me.chat] : []), ...(await pushRecipients(tx, workspaceId, [user.id])).map((d) => d.recipient)]);
  await signal(tx, { w: workspaceId, t: "read", u: user.id });
  if (seen.length) await signal(tx, { w: workspaceId, t: "inbox", u: user.id });
}

/** They saw everything up to this message. */
export async function markChannelRead(user: CurrentUser, siteId: string | null, seq: number) {
  await db.transaction(async (tx) => {
    await findChannel(tx, user, siteId);
    // Nobody can have read what isn't written yet.
    await saveRead(tx, user, siteId, Math.min(z.number().int().min(0).parse(seq), await lastRev(tx, user.workspace.id)));
  });
}

/** Locked, and only for who may write there. */
async function findMessage(tx: Tx, user: CurrentUser, messageId: string) {
  const [m] = await tx.select().from(chatMessages).where(and(eq(chatMessages.id, uuid.parse(messageId)), messageScope(user))).for("update");
  if (!m || m.deletedAt || m.kind !== "message") throw new UserError("This message isn't here any more.");
  return { m, channel: await findChannel(tx, user, m.siteId, "write") };
}
const target = (m: Row, channel: Channel) => ({ type: "chat_message", id: m.id, name: channel.name });

export async function editMessage(user: CurrentUser, messageId: string, text: string) {
  const body = z.string().trim().max(MAX_MESSAGE, "This message is too long.").parse(text);
  await db.transaction(async (tx) => {
    const { m, channel } = await findMessage(tx, user, messageId);
    if (m.authorId !== user.id) throw new ForbiddenError("You can only change your own messages.");
    if (m.body === body) return;
    if (!body && !(await tx.$count(chatAttachments, eq(chatAttachments.messageId, m.id)))) throw new UserError("Write something first, or delete the message.");
    const [after] = await tx.update(chatMessages).set({ body, editedAt: new Date(), rev: await nextRev(tx, m.workspaceId) }).where(eq(chatMessages.id, m.id)).returning();
    await tellMentioned(tx, user, channel, after!, findMentions(m.body, await channelPeople(tx, m.workspaceId, m.siteId)));
    await logUserAction(tx, user, { action: "chat.edit", target: target(m, channel), data: m.siteId ? { siteId: m.siteId } : undefined });
    await signal(tx, { w: m.workspaceId, t: "chat" });
  });
}

/** Its place stays in the conversation, its text and files don't. */
export async function deleteMessage(user: CurrentUser, messageId: string) {
  const keys = await db.transaction(async (tx) => {
    const { m, channel } = await findMessage(tx, user, messageId);
    if (m.authorId !== user.id) throw new ForbiddenError("You can only delete your own messages.");
    await tx.update(chatMessages).set({ body: "", deletedAt: new Date(), rev: await nextRev(tx, m.workspaceId) }).where(eq(chatMessages.id, m.id));
    const files = await tx.delete(chatAttachments).where(eq(chatAttachments.messageId, m.id)).returning({ key: chatAttachments.storageKey });
    // What it said is in the notifications too.
    const told = await tx.update(inboxItems).set({ body: "Message deleted", readAt: sql`coalesce(${inboxItems.readAt}, now())` }).where(and(eq(inboxItems.workspaceId, m.workspaceId), eq(inboxItems.category, "chat"), eq(inboxItems.subjectId, m.id))).returning({ userId: inboxItems.userId });
    await dropWaiting(tx, m.workspaceId, sql`${events.payload}->>'messageId' = ${m.id}`);
    await tx.update(events).set({ payload: sql`jsonb_set(${events.payload}, '{text}', '"Message deleted"')` }).where(and(eq(events.workspaceId, m.workspaceId), eq(events.type, "chat.mentioned"), sql`${events.payload}->>'messageId' = ${m.id}`));
    await logUserAction(tx, user, { action: "chat.delete", target: target(m, channel), data: m.siteId ? { siteId: m.siteId } : undefined });
    await signal(tx, { w: m.workspaceId, t: "chat" });
    for (const u of new Set(told.map((t) => t.userId))) await signal(tx, { w: m.workspaceId, t: "inbox", u });
    return files.map((f) => f.key);
  });
  // Only after the database agreed.
  for (const key of keys) await removeFile(key).catch((err: Error) => console.error("[chat] file not removed:", err.message));
}

/** Adds a reaction, or takes it back. */
export async function react(user: CurrentUser, messageId: string, emoji: string) {
  z.enum(REACTIONS).parse(emoji);
  await db.transaction(async (tx) => {
    const { m } = await findMessage(tx, user, messageId);
    const mine = and(eq(chatReactions.messageId, m.id), eq(chatReactions.userId, user.id), eq(chatReactions.emoji, emoji));
    if (!(await tx.delete(chatReactions).where(mine).returning()).length) await tx.insert(chatReactions).values({ workspaceId: m.workspaceId, messageId: m.id, userId: user.id, emoji });
    await tx.update(chatMessages).set({ rev: await nextRev(tx, m.workspaceId) }).where(eq(chatMessages.id, m.id));
    await signal(tx, { w: m.workspaceId, t: "chat" });
  });
}

/** Nothing is saved, the others only see it for a moment. */
export async function tellTyping(user: CurrentUser, siteId: string | null) {
  if (!mayDo(user, "write", siteId)) throw new ForbiddenError();
  await signal(db, { w: user.workspace.id, t: "typing", site: siteId, u: user.id, name: user.name || user.email });
}
