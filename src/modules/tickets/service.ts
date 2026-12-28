import { and, asc, desc, eq, gt, inArray, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { logActivity } from "@/core/activity/service";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { MAX_FILES } from "@/core/files/limits";
import { removeFile } from "@/core/files/store";
import { unreadAbout, unreadSubjects } from "@/core/inbox/service";
import { signal } from "@/core/live/signal";
import { runHooks } from "@/core/modules/hooks";
import type { TicketFacts } from "@/core/modules/types";
import type { Member } from "@/core/recipients/people";
import { authorize, can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { iconSrc } from "@/core/sites/icons";
import { siteIcons, sites } from "@/core/sites/schema";
import { findMentions } from "@/core/text/mentions";
import { users } from "@/core/users/schema";
import { optionalUuid, uuid } from "@/core/validation";
import { findTicket, mayDo, ticketScope } from "./access";
import { MAX_LABEL, MAX_LABELS, PRIORITIES, TICKET_STATUSES, TICKET_TYPES, type TicketStatus } from "./constants";
import { dropWaitingEmails, notifyPeople, turnOf, type NewsKind, type Ticket } from "./notify";
import { findRoute, routeTicket, ticketPeople, type Person } from "./people";
import { ticketAttachments, ticketComments, ticketCounters, ticketEvents, ticketLinks, tickets, ticketWatchers } from "./schema";

/* ---------- Reading ---------- */

/** With so many done tickets, the older ones are only found by their address or on their site. */
export const DONE_SHOWN = 300;
const [assignee, waiting] = [alias(users, "assignee"), alias(users, "waiting_on")];

/** The open ones, and the last ones that are done. */
export async function listTickets(user: CurrentUser, o: { siteId?: string } = {}) {
  authorize(user, "tickets.read", o.siteId ? { siteId: o.siteId } : undefined);
  const read = (done: boolean) =>
    db
      .select({
        id: tickets.id, number: tickets.number, type: tickets.type, title: tickets.title, status: tickets.status, priority: tickets.priority, source: tickets.source, labels: tickets.labels,
        dueAt: tickets.dueAt, createdAt: tickets.createdAt, updatedAt: tickets.updatedAt, doneAt: tickets.doneAt, assigneeId: tickets.assigneeId, requesterId: tickets.requesterId, waitingOnUserId: tickets.waitingOnUserId,
        siteId: tickets.siteId, site: sites.name, domain: sites.domain,
        assigneeName: assignee.name, assigneeEmail: assignee.email, waitingName: waiting.name, waitingEmail: waiting.email,
      })
      .from(tickets)
      .leftJoin(sites, eq(sites.id, tickets.siteId))
      .leftJoin(assignee, eq(assignee.id, tickets.assigneeId))
      .leftJoin(waiting, eq(waiting.id, tickets.waitingOnUserId))
      .where(and(ticketScope(user), o.siteId ? eq(tickets.siteId, o.siteId) : undefined, done ? eq(tickets.status, "done") : ne(tickets.status, "done")))
      .orderBy(desc(done ? tickets.doneAt : tickets.updatedAt))
      .limit(done ? DONE_SHOWN : 2000);
  const [open, done, unread] = await Promise.all([read(false), read(true), unreadSubjects(user)]);
  return [...open, ...done].map(({ assigneeName, assigneeEmail, waitingName, waitingEmail, ...t }) => ({
    ...t,
    assignee: assigneeName || assigneeEmail,
    waitingOn: waitingName || waitingEmail,
    unread: unread.has(t.id),
    /** This person has to do something now. */
    mine: { turn: turnOf(t) === user.id, assigned: t.assigneeId === user.id || t.requesterId === user.id },
  }));
}
export type TicketRow = Awaited<ReturnType<typeof listTickets>>[number];

/** Who gets the ticket when it is sent back: the other side of the conversation. Null when there is nobody else. */
export function otherSide(t: Pick<Ticket, "assigneeId" | "requesterId">, authors: (string | null)[], me: string, people: Person[]): string | null {
  const known = (id: string | null): id is string => id !== null && id !== me && people.some((p) => p.id === id);
  // Someone in between sends it to the one who works on it.
  const sides = me === t.assigneeId ? [t.requesterId] : [t.assigneeId, t.requesterId];
  return sides.find(known) ?? [...authors].reverse().find(known) ?? null;
}

export async function getTicket(user: CurrentUser, number: number) {
  const t = await findTicket(db, user, number);
  // Internal replies are for the same people as the internal notes of a site.
  const internal = t.siteId ? can(user, "core.sites.internal", { siteId: t.siteId }) : true;
  const [comments, files, changes, people, [site], unread, watching, labelOptions, links] = await Promise.all([
    db.select().from(ticketComments).where(and(eq(ticketComments.ticketId, t.id), internal ? undefined : eq(ticketComments.internal, false))).orderBy(asc(ticketComments.createdAt)),
    db.select().from(ticketAttachments).where(eq(ticketAttachments.ticketId, t.id)).orderBy(asc(ticketAttachments.createdAt)),
    db.select().from(ticketEvents).where(eq(ticketEvents.ticketId, t.id)).orderBy(asc(ticketEvents.createdAt)),
    ticketPeople(db, t.workspaceId, t.siteId),
    t.siteId ? db.select({ id: sites.id, name: sites.name, domain: sites.domain, icon: siteIcons.version }).from(sites).leftJoin(siteIcons, eq(siteIcons.siteId, sites.id)).where(eq(sites.id, t.siteId)) : [],
    unreadAbout(user, t.id),
    db.select({ id: ticketWatchers.userId }).from(ticketWatchers).where(eq(ticketWatchers.ticketId, t.id)).orderBy(asc(ticketWatchers.createdAt)),
    usedLabels(db, user),
    db.select({ id: ticketLinks.id, kind: ticketLinks.kind, title: ticketLinks.title, href: ticketLinks.href }).from(ticketLinks).where(eq(ticketLinks.ticketId, t.id)).orderBy(asc(ticketLinks.createdAt)),
  ]);
  const ids = [t.assigneeId, t.requesterId, t.waitingOnUserId, ...watching.map((w) => w.id), ...comments.flatMap((c) => [c.authorId, c.deletedBy]), ...changes.flatMap((c) => [c.actorId, c.waitingOnUserId, c.kind === "assignee" ? c.value : null])].filter((id) => id !== null);
  // Also the ones who left, so their old replies keep a name.
  const names = new Map(ids.length ? (await db.select({ id: users.id, name: users.name, email: users.email }).from(users).where(inArray(users.id, ids))).map((u) => [u.id, u.name || u.email]) : []);
  const nameOf = (id: string | null) => (id ? (names.get(id) ?? people.find((p) => p.id === id)?.name ?? "Someone") : null);
  const personOf = (id: string | null) => (id ? { id, name: nameOf(id)! } : null);
  const filesOf = (commentId: string | null) => files.filter((f) => f.commentId === commentId).map(({ id, fileName, mime, size }) => ({ id, fileName, mime, size }));
  const may = { reply: mayDo(user, "reply", t.siteId), manage: mayDo(user, "manage", t.siteId) };
  const back = may.reply && t.status !== "done" ? otherSide(t, comments.map((c) => c.authorId), user.id, people) : null;
  return {
    id: t.id, number: t.number, type: t.type, title: t.title, description: t.description, status: t.status, priority: t.priority, source: t.source,
    dueAt: t.dueAt, clientVisible: t.clientVisible, createdAt: t.createdAt, doneAt: t.doneAt,
    site: site ? { ...site, icon: iconSrc(site.id, site.icon) } : null,
    assignee: personOf(t.assigneeId),
    requester: personOf(t.requesterId),
    waitingOn: personOf(t.waitingOnUserId),
    files: filesOf(null),
    labels: t.labels, labelOptions, links: links.filter((l) => l.kind !== "chat" || (t.siteId ? can(user, "chat.read", { siteId: t.siteId }) : canEverywhere(user, "chat.read"))),
    watchers: watching.map((w) => personOf(w.id)!),
    entries: [
      ...comments.map((c) => ({ kind: "comment" as const, id: c.id, at: c.createdAt, author: nameOf(c.authorId), body: c.body, internal: c.internal, deleted: c.deletedAt ? { by: nameOf(c.deletedBy) } : null, files: filesOf(c.id) })),
      ...changes.filter((c) => c.kind !== "comment_deleted" && c.kind !== "created").map((c) => ({ kind: "change" as const, id: c.id, at: c.createdAt, actor: nameOf(c.actorId), what: c.kind, value: c.kind === "assignee" ? nameOf(c.value) : c.value, waitingOn: nameOf(c.waitingOnUserId), onMe: c.waitingOnUserId === user.id })),
    ].sort((a, b) => a.at.getTime() - b.at.getTime()),
    people: people.map(({ id, name }) => ({ id, name })),
    sendBackTo: personOf(back),
    /** News about it this person has not seen. */
    unread, may,
  };
}
export type TicketView = Awaited<ReturnType<typeof getTicket>>;

/** Sites this person may open a ticket for, and whether one without a site is fine too. */
export async function newTicketOptions(user: CurrentUser) {
  if (!can(user, "tickets.create")) return null;
  const list = await db.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(and(siteScope(user), isNull(sites.archivedAt))).orderBy(asc(sites.name));
  return { sites: list, withoutSite: mayDo(user, "create", null), labels: await usedLabels(db, user) };
}
export type NewTicketOptions = NonNullable<Awaited<ReturnType<typeof newTicketOptions>>>;

/** Every label on the tickets this person sees. */
async function usedLabels(ex: Executor, user: CurrentUser) {
  const rows = await ex.selectDistinct({ label: sql<string>`unnest(${tickets.labels})` }).from(tickets).where(ticketScope(user));
  return rows.map((r) => r.label).sort((a, b) => a.localeCompare(b));
}

/** "Urgent fix" and "urgent fix" are one label: the spelling that is used already wins. */
async function sameSpelling(tx: Tx, workspaceId: string, labels: string[]) {
  if (!labels.length) return [];
  const known = await tx.selectDistinct({ label: sql<string>`unnest(${tickets.labels})` }).from(tickets).where(eq(tickets.workspaceId, workspaceId));
  const spelled = labels.map((l) => known.find((k) => k.label.toLowerCase() === l.toLowerCase())?.label ?? l);
  return spelled.filter((l, i) => spelled.findIndex((x) => x.toLowerCase() === l.toLowerCase()) === i);
}

/** For the dialog: who would get it, and who else could. */
export async function previewRoute(user: CurrentUser, siteId: string | null, type: Ticket["type"]) {
  if (!mayDo(user, "create", siteId)) throw new ForbiddenError();
  if (siteId) await assertSite(db, user, siteId);
  const people = await ticketPeople(db, user.workspace.id, siteId);
  return { assigneeId: await routeTicket(db, user.workspace.id, siteId, type, people), people: people.map(({ id, name }) => ({ id, name })) };
}

async function assertSite(ex: Executor, user: CurrentUser, siteId: string) {
  const [site] = await ex.select({ id: sites.id }).from(sites).where(and(eq(sites.id, siteId), siteScope(user), isNull(sites.archivedAt)));
  if (!site) throw new UserError("Site not found.");
}

/* ---------- Writing ---------- */

/** Saves a new ticket with the next number. Also for the ones the system opens. */
export async function insertTicket(tx: Tx, values: Omit<typeof tickets.$inferInsert, "number">, actor: { id: string; label: string; ip?: string } | null) {
  const [counter] = await tx
    .insert(ticketCounters)
    .values({ workspaceId: values.workspaceId, last: 1 })
    .onConflictDoUpdate({ target: ticketCounters.workspaceId, set: { last: sql`${ticketCounters.last} + 1` } })
    .returning();
  const [ticket] = await tx.insert(tickets).values({ ...values, number: counter!.last }).returning();
  await tx.insert(ticketEvents).values({ workspaceId: ticket!.workspaceId, ticketId: ticket!.id, actorId: actor?.id, kind: "created" });
  await logTicket(tx, ticket!, actor, "ticket.create", { type: ticket!.type, priority: ticket!.priority });
  return ticket!;
}

const actorOf = (user: CurrentUser) => ({ id: user.id, label: user.email, ip: user.ip });
/** Pages that show it load it again. */
const tellPages = (tx: Tx, t: Ticket) => signal(tx, { w: t.workspaceId, t: "ticket", number: t.number, site: t.siteId });
export async function logTicket(tx: Tx, t: Ticket, actor: { id: string; label: string; ip?: string } | null, action: string, data?: Record<string, unknown>) {
  await tellPages(tx, t);
  await logActivity(tx, {
    workspaceId: t.workspaceId, actor: actor ?? { id: null, label: "System" }, ip: actor?.ip, action,
    // By its number, because that is its address too.
    target: { type: "ticket", id: String(t.number), name: `#${t.number} ${t.title}` },
    data: { ...(t.siteId && { siteId: t.siteId }), ...data },
  });
}

/** Gives uploaded files their place. Only files of this person that aren't used yet. */
async function attach(tx: Tx, user: CurrentUser, ids: string[], ticketId: string, commentId: string | null) {
  if (!ids.length) return;
  const done = await tx
    .update(ticketAttachments)
    .set({ ticketId, commentId })
    .where(and(inArray(ticketAttachments.id, ids), eq(ticketAttachments.workspaceId, user.workspace.id), eq(ticketAttachments.uploadedBy, user.id), isNull(ticketAttachments.ticketId)))
    .returning({ id: ticketAttachments.id });
  if (done.length !== new Set(ids).size) throw new UserError("One of the files is not there any more. Add it again.");
}

const fileIds = z.array(uuid).max(MAX_FILES, `At most ${MAX_FILES} files`).default([]);
/** "2026-12-31". Saved as its midnight in UTC, like the dates of renewals. */
const optionalDay = z.preprocess((v) => (v === "" || v === undefined ? null : v), z.iso.date("Choose a date").transform((d) => new Date(`${d}T00:00:00Z`)).nullable());

const labelList = z.array(z.string().trim().min(1).max(MAX_LABEL, `At most ${MAX_LABEL} letters in a label`).transform((l) => l.replace(/\s+/g, " "))).max(MAX_LABELS, `At most ${MAX_LABELS} labels`);

export const ticketInput = z.object({
  siteId: optionalUuid,
  type: z.enum(TICKET_TYPES),
  title: z.string().trim().min(1, "Enter a title").max(200),
  description: z.string().trim().max(20_000).default(""),
  priority: z.enum(PRIORITIES).default("normal"),
  dueAt: optionalDay,
  /** Empty: whoever is responsible for it. */
  assigneeId: optionalUuid,
  labels: labelList.default([]),
  files: fileIds,
});

type TicketFields = z.input<typeof ticketInput>;
export type NewTicket = Pick<TicketFields, "type" | "title"> & Partial<TicketFields>;

export interface TicketLink { kind: string; refId: string; title: string; href: string }

/** The tickets something else can be about: the open ones, and what was finished in the last month. */
export async function ticketChoices(user: CurrentUser) {
  if (!can(user, "tickets.read")) return [];
  return db
    .select({ id: tickets.id, number: tickets.number, title: tickets.title, siteId: tickets.siteId })
    .from(tickets)
    .where(and(ticketScope(user), or(ne(tickets.status, "done"), gt(tickets.updatedAt, new Date(Date.now() - 30 * 86_400_000)))))
    .orderBy(desc(tickets.updatedAt))
    .limit(300);
}

/** Shows on the ticket what was made for it. */
export const linkToTicket = async (tx: Tx, user: CurrentUser, ticketId: string, link: TicketLink): Promise<void> => void await saveLink(tx, { id: ticketId, workspaceId: user.workspace.id }, user.id, link);
export const saveLink = (tx: Tx, t: Pick<Ticket, "id" | "workspaceId">, createdBy: string | null, link: TicketLink) => tx.insert(ticketLinks).values({ ...link, workspaceId: t.workspaceId, ticketId: t.id, createdBy }).onConflictDoNothing();

/** For the channel of a site. Null for people who don't see its tickets. */
export async function countOpenTickets(user: CurrentUser, siteId: string) {
  if (!mayDo(user, "read", siteId)) return null;
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(tickets).where(and(ticketScope(user), eq(tickets.siteId, siteId), ne(tickets.status, "done")));
  return row!.n;
}

export async function createTicket(user: CurrentUser, input: NewTicket, { links = [] }: { links?: TicketLink[] } = {}) {
  const { files, ...data } = ticketInput.parse(input);
  if (!mayDo(user, "create", data.siteId)) throw data.siteId || !can(user, "tickets.create") ? new ForbiddenError() : new UserError("Choose a site.");
  const workspaceId = user.workspace.id;
  return db.transaction(async (tx) => {
    if (data.siteId) await assertSite(tx, user, data.siteId);
    const people = await ticketPeople(tx, workspaceId, data.siteId);
    if (data.assigneeId && !people.some((p) => p.id === data.assigneeId)) throw new UserError("This person can't open tickets of this site.");
    const route = data.assigneeId ? { id: data.assigneeId, anyone: false } : await findRoute(tx, workspaceId, data.siteId, data.type, people);
    const assigneeId = route.id;
    const ticket = await insertTicket(tx, { ...data, labels: await sameSpelling(tx, workspaceId, data.labels), workspaceId, assigneeId, requesterId: user.id }, actorOf(user));
    await attach(tx, user, files, ticket.id, null);
    if (links.length) await tx.insert(ticketLinks).values(links.map((l) => ({ ...l, workspaceId, ticketId: ticket.id, createdBy: user.id })));
    const me = user.name || user.email;
    await runHooks(tx, workspaceId, "ticketOpened", factsOf(ticket, people), { id: user.id, name: me }, links.find((l) => l.kind === "chat")?.refId ?? null, (l) => saveLink(tx, ticket, user.id, l));
    await notifyPeople(tx, ticket, people, {
      actorId: user.id, text: ticket.description, anyone: route.anyone, about: { kind: "created", title: `${me} opened` },
      news: [
        { userId: assigneeId, kind: "assigned", title: `${me} asked you for` },
        ...findMentions(ticket.description, people).map((userId) => ({ userId, kind: "mention" as const, title: `${me} mentioned you in` })),
      ],
    });
    return ticket;
  });
}

export const replyInput = z
  .object({ body: z.string().trim().max(20_000).default(""), files: fileIds, sendBack: z.boolean().default(false) })
  .refine((r) => r.body || r.files.length, "Write something first.");

/** A plain reply keeps the status. With `sendBack` it is the other side's turn after it. */
export async function replyToTicket(user: CurrentUser, number: number, input: z.input<typeof replyInput>) {
  const { body, files, sendBack } = replyInput.parse(input);
  return db.transaction(async (tx) => {
    const before = await findTicket(tx, user, number, { may: "reply", lock: true });
    const people = await ticketPeople(tx, before.workspaceId, before.siteId);
    const authors = (await tx.select({ id: ticketComments.authorId }).from(ticketComments).where(eq(ticketComments.ticketId, before.id)).orderBy(asc(ticketComments.createdAt))).map((c) => c.id);
    let ticket = before;
    const [comment] = await tx.insert(ticketComments).values({ workspaceId: before.workspaceId, ticketId: before.id, authorId: user.id, body }).returning();
    await attach(tx, user, files, before.id, comment!.id);
    if (sendBack) {
      if (before.status === "done") throw new UserError("This ticket is done. Reopen it first.");
      const to = otherSide(before, authors, user.id, people);
      if (!to) throw new UserError("There is nobody else to send it back to.");
      ticket = await setStatus(tx, before, user, "waiting", to);
    } else {
      [ticket] = (await tx.update(tickets).set({ updatedAt: new Date() }).where(eq(tickets.id, before.id)).returning()) as [Ticket];
    }
    await tellPages(tx, ticket);
    await tellModules(tx, before, ticket, people, user);
    await dropWaitingEmails(tx, ticket.id, user.email);
    const me = user.name || user.email;
    const involved = [ticket.requesterId, ticket.assigneeId, ticket.waitingOnUserId, ...authors, ...(await watchersOf(tx, ticket.id))];
    await notifyPeople(tx, ticket, people, {
      actorId: user.id, text: body || `${files.length} file${files.length === 1 ? "" : "s"}`, about: { kind: "reply", title: `${me} replied on` },
      news: [
        ...involved.map((userId) => ({ userId, kind: "reply" as NewsKind, title: `${me} replied on` })),
        ...(sendBack ? [{ userId: ticket.waitingOnUserId, kind: "turn" as const, title: `${me} is waiting for you on` }] : []),
        ...findMentions(body, people).map((userId) => ({ userId, kind: "mention" as const, title: `${me} mentioned you in` })),
      ],
    });
    return ticket;
  });
}

/** For the other modules. `people`: who can open it. */
export const factsOf = (t: Ticket, people: Member[]): TicketFacts => ({
  id: t.id, workspaceId: t.workspaceId, siteId: t.siteId, number: t.number, title: t.title, status: t.status, priority: t.priority, type: t.type,
  assignee: people.find((p) => p.id === t.assigneeId)?.name ?? null, standIn: t.assigneeId ?? people.find((p) => p.isOwner)?.id ?? null,
});
/** After every change, once: what it was, and what it is now. */
export const tellModules = (tx: Tx, before: Ticket, after: Ticket, people: Member[], user: CurrentUser | null) =>
  runHooks(tx, after.workspaceId, "ticketChanged", factsOf(after, people), user && { id: user.id, name: user.name || user.email }, after.status === "done" && before.status !== "done");

/** Something the app found out, for the team: the client doesn't see it, and nobody is told. */
export async function addSystemNote(user: CurrentUser, number: number, body: string) {
  await db.transaction(async (tx) => {
    const t = await findTicket(tx, user, number);
    await tx.insert(ticketComments).values({ workspaceId: t.workspaceId, ticketId: t.id, body, internal: true });
    await tellPages(tx, t);
  });
}

export const watchersOf = async (ex: Executor, ticketId: string) => (await ex.select({ id: ticketWatchers.userId }).from(ticketWatchers).where(eq(ticketWatchers.ticketId, ticketId))).map((w) => w.id);

/** Follow a ticket, or stop. Everyone who reads it may do that; for someone else it takes the right to manage it. */
export async function setWatcher(user: CurrentUser, number: number, userId: string, on: boolean) {
  await db.transaction(async (tx) => {
    const t = await findTicket(tx, user, number, { may: userId === user.id ? "read" : "manage" });
    const person = (await ticketPeople(tx, t.workspaceId, t.siteId)).find((p) => p.id === userId);
    if (on && !person) throw new UserError("This person can't open tickets of this site.");
    const changed = on
      ? await tx.insert(ticketWatchers).values({ workspaceId: t.workspaceId, ticketId: t.id, userId }).onConflictDoNothing().returning()
      : await tx.delete(ticketWatchers).where(and(eq(ticketWatchers.ticketId, t.id), eq(ticketWatchers.userId, userId))).returning();
    if (changed.length) await logTicket(tx, t, actorOf(user), on ? "ticket.follow" : "ticket.unfollow", { person: person?.name });
  });
}

/** Changes the status and writes it down. The caller has locked the ticket and tells people. */
export async function setStatus(tx: Tx, t: Ticket, user: CurrentUser | null, status: TicketStatus, waitingOnUserId: string | null = null): Promise<Ticket> {
  if (t.status === status && t.waitingOnUserId === waitingOnUserId) return t;
  const now = new Date();
  const [after] = await tx.update(tickets).set({ status, waitingOnUserId, doneAt: status === "done" ? now : null }).where(eq(tickets.id, t.id)).returning();
  await tx.insert(ticketEvents).values({ workspaceId: t.workspaceId, ticketId: t.id, actorId: user?.id, kind: "status", value: status, waitingOnUserId });
  await logTicket(tx, t, user && actorOf(user), status === "done" ? "ticket.done" : t.status === "done" ? "ticket.reopen" : "ticket.update", { status: { from: t.status, to: status } });
  if (status === "done" && t.siteId) {
    const authorId = await whoWorked(tx, t, user);
    if (authorId) await runHooks(tx, t.workspaceId, "workDone", { workspaceId: t.workspaceId, siteId: t.siteId, type: t.type === "domain" ? "technical" : t.type, title: t.title, source: "ticket", ticketId: t.id, ticketNumber: t.number, authorId, at: now });
  }
  return after!;
}

/** Null when a problem went away before anyone touched its ticket: then no work was done on the site. */
async function whoWorked(tx: Tx, t: Ticket, user: CurrentUser | null) {
  if (user) return t.assigneeId ?? user.id;
  const [[comment], [change]] = [
    await tx.select({ id: ticketComments.authorId }).from(ticketComments).where(and(eq(ticketComments.ticketId, t.id), sql`${ticketComments.authorId} is not null`)).orderBy(desc(ticketComments.createdAt)).limit(1),
    await tx.select({ id: ticketEvents.actorId }).from(ticketEvents).where(and(eq(ticketEvents.ticketId, t.id), sql`${ticketEvents.actorId} is not null`)).orderBy(desc(ticketEvents.createdAt)).limit(1),
  ];
  return comment || change ? (t.assigneeId ?? comment?.id ?? change?.id ?? null) : null;
}

export const ticketChanges = z.object({
  status: z.enum(TICKET_STATUSES).optional(),
  /** Null: it waits on the client. */
  waitingOnUserId: uuid.nullable().optional(),
  assigneeId: optionalUuid.optional(),
  priority: z.enum(PRIORITIES).optional(),
  dueAt: optionalDay.optional(),
  labels: labelList.optional(),
  clientVisible: z.boolean().optional(),
});

const STATUS_NEWS: Record<TicketStatus, string> = { new: "reopened", in_progress: "started on", waiting: "is waiting for an answer on", done: "finished" };
const day = (d: Date | null) => d?.toISOString().slice(0, 10) ?? null;

export async function updateTicket(user: CurrentUser, number: number, input: z.input<typeof ticketChanges>) {
  // An optional date without a value would become "no date".
  const given = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
  const c = ticketChanges.parse(given);
  return db.transaction(async (tx) => {
    const before = await findTicket(tx, user, number, { may: "manage", lock: true });
    const people = await ticketPeople(tx, before.workspaceId, before.siteId);
    const isPerson = (id: string) => people.some((p) => p.id === id);
    const base = { workspaceId: before.workspaceId, ticketId: before.id, actorId: user.id };
    const me = user.name || user.email;
    const news: { userId: string | null; kind: NewsKind; title: string }[] = [];
    let ticket = before;
    const change = async (values: Partial<Ticket>, kind: "assignee" | "priority" | "due" | "labels" | null, value: string | null, data: Record<string, unknown>) => {
      [ticket] = (await tx.update(tickets).set(values).where(eq(tickets.id, before.id)).returning()) as [Ticket];
      if (kind) await tx.insert(ticketEvents).values({ ...base, kind, value });
      await logTicket(tx, before, actorOf(user), kind === "assignee" ? "ticket.assign" : "ticket.update", data);
    };
    if ("assigneeId" in given && c.assigneeId !== before.assigneeId) {
      if (c.assigneeId && !isPerson(c.assigneeId)) throw new UserError("This person can't open tickets of this site.");
      await change({ assigneeId: c.assigneeId }, "assignee", c.assigneeId ?? null, { assignee: { from: before.assigneeId, to: c.assigneeId } });
      news.push({ userId: c.assigneeId ?? null, kind: "assigned", title: `${me} assigned you` });
    }
    if (c.priority && c.priority !== before.priority) await change({ priority: c.priority }, "priority", c.priority, { priority: { from: before.priority, to: c.priority } });
    if ("dueAt" in given && day(c.dueAt ?? null) !== day(before.dueAt)) await change({ dueAt: c.dueAt }, "due", day(c.dueAt ?? null), { due: { from: day(before.dueAt), to: day(c.dueAt ?? null) } });
    if (c.labels) {
      const labels = await sameSpelling(tx, before.workspaceId, c.labels);
      if (labels.join("\n") !== before.labels.join("\n")) await change({ labels }, "labels", labels.join(", "), { labels: { from: before.labels.join(", "), to: labels.join(", ") } });
    }
    if (c.clientVisible !== undefined && c.clientVisible !== before.clientVisible) await change({ clientVisible: c.clientVisible }, null, null, { clientSees: { from: before.clientVisible, to: c.clientVisible } });
    if (c.status) {
      let on: string | null = null;
      if (c.status === "waiting") {
        on = c.waitingOnUserId !== undefined ? c.waitingOnUserId : (before.waitingOnUserId ?? otherSide(ticket, [], user.id, people));
        if (on && !isPerson(on)) throw new UserError("Choose who it is waiting on.");
      }
      const changed = await setStatus(tx, ticket, user, c.status, on);
      if (changed !== ticket && on) news.push({ userId: on, kind: "turn", title: `${me} is waiting for you on` });
      ticket = changed;
    }
    await tellPages(tx, ticket);
    await tellModules(tx, before, ticket, people, user);
    await dropWaitingEmails(tx, ticket.id, user.email);
    const about = ticket.status === before.status ? undefined : { kind: "status" as const, title: `${me} ${STATUS_NEWS[ticket.status]}` };
    if (about) news.push(...(await watchersOf(tx, ticket.id)).map((userId) => ({ userId, ...about })));
    // Whoever asked for it hears that it is done, also without following it.
    if (about && ticket.status === "done") news.push({ userId: ticket.requesterId, ...about });
    await notifyPeople(tx, ticket, people, { actorId: user.id, news, text: "", about });
    if (ticket.priority === "urgent" && before.priority !== "urgent" && ticket.status !== "done") await notifyPeople(tx, ticket, people, { actorId: user.id, news: [], text: ticket.description, about: { kind: "raised", title: `${me} made it urgent:` } });
    return ticket;
  });
}

/** Its place stays in the conversation, its text and files don't. */
export async function deleteComment(user: CurrentUser, number: number, commentId: string) {
  const keys = await db.transaction(async (tx) => {
    const t = await findTicket(tx, user, number, { may: "manage", lock: true });
    const [comment] = await tx.select().from(ticketComments).where(and(eq(ticketComments.id, commentId), eq(ticketComments.ticketId, t.id), isNull(ticketComments.deletedAt)));
    if (!comment) throw new UserError("Reply not found.");
    await tx.update(ticketComments).set({ body: "", deletedAt: new Date(), deletedBy: user.id }).where(eq(ticketComments.id, commentId));
    const files = await tx.delete(ticketAttachments).where(eq(ticketAttachments.commentId, commentId)).returning({ key: ticketAttachments.storageKey });
    await tx.insert(ticketEvents).values({ workspaceId: t.workspaceId, ticketId: t.id, actorId: user.id, kind: "comment_deleted" });
    await logTicket(tx, t, actorOf(user), "ticket.comment_delete");
    return files.map((f) => f.key);
  });
  // Only after the database agreed.
  for (const key of keys) await removeFile(key).catch((err: Error) => console.error("[tickets] file not removed:", err.message));
}

/** For the site's page: how many are open, and whose turn it is. */
export async function openRequests(user: CurrentUser, siteId: string) {
  const open = (await listTickets(user, { siteId })).filter((t) => t.status !== "done");
  return { open, onMe: open.filter((t) => t.mine.turn).length, waiting: open.filter((t) => t.status === "waiting") };
}

