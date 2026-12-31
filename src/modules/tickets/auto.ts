import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { emitEvent } from "@/core/events/service";
import { UserError } from "@/core/errors";
import { runHooks } from "@/core/modules/hooks";
import type { EventFacts, ProblemInfo } from "@/core/modules/types";
import type { CurrentUser } from "@/core/permissions/can";
import { getSettings } from "@/core/settings/service";
import { sites } from "@/core/sites/schema";
import { workspaceModules } from "@/core/workspaces/schema";
import { eventDef, modules } from "@/registry";
import { formatDate } from "@/ui/format";
import type { TicketSettings } from "./config";
import { notifyPeople } from "./notify";
import { routeTicket, ticketPeople } from "./people";
import { ticketComments, ticketEvents, tickets } from "./schema";
import { findTicket } from "./access";
import { factsOf, insertTicket, linkToTicket, logTicket, saveLink, setStatus, tellModules, watchersOf } from "./service";

/** Alerts about problems that can open a ticket. */
const TYPES = modules.flatMap((m) => Object.entries(m.events).filter(([, def]) => def.problem).map(([type]) => ({ module: m.key, type })));

type Info = ProblemInfo & { ticket: NonNullable<ProblemInfo["ticket"]> };
function infoOf(e: EventFacts & { module: string }, now: Date): Info | null {
  const info = eventDef(e.module, e.type)?.problem?.(e, { now, date: (d) => formatDate(d, "UTC", false) });
  return info?.ticket ? (info as Info) : null;
}
const keyOf = (i: ProblemInfo) => `${i.key}@${i.occurrence}`;

/**
 * Brings the automatic tickets in line with the open problems: a ticket for each
 * new one, and the end of those that are over. It looks at the state and not at
 * single events, so nothing is lost while the worker is off, and running it
 * twice changes nothing.
 */
export async function syncAutoTickets(workspaceId: string, now = new Date()) {
  const [settings, on] = await Promise.all([
    getSettings<TicketSettings>(db, workspaceId, "tickets"),
    db.select({ key: workspaceModules.module }).from(workspaceModules).where(and(eq(workspaceModules.workspaceId, workspaceId), eq(workspaceModules.enabled, true))),
  ]);
  const types = TYPES.filter((t) => on.some((m) => m.key === t.module)).map((t) => t.type);
  if (!types.length) return;
  // Read before the open ones: an alert that is replaced by a newer one must not look like the end.
  const over = await solved(workspaceId);
  const open = (
    await db
      .select({ event: events })
      .from(events)
      .leftJoin(sites, eq(sites.id, events.siteId))
      .where(and(eq(events.workspaceId, workspaceId), inArray(events.type, types), eq(events.quiet, false), isNull(events.resolvedAt), isNull(sites.archivedAt)))
      .orderBy(events.createdAt)
  ).flatMap(({ event }) => {
    const info = infoOf(event, now);
    return info ? [{ event, info, key: keyOf(info) }] : [];
  });
  if (open.length) {
    const known = await db.select({ key: tickets.sourceKey, id: tickets.id, eventId: tickets.sourceEventId }).from(tickets).where(and(eq(tickets.workspaceId, workspaceId), inArray(tickets.sourceKey, open.map((o) => o.key))));
    // The newest alert of each problem.
    for (const p of new Map(open.map((o) => [o.key, o])).values()) {
      const ticket = known.find((k) => k.key === p.key);
      if (ticket) {
        if (ticket.eventId !== p.event.id) await db.transaction((tx) => follow(tx, ticket.id, p.event));
      } else if ((settings.autoSeverities as string[]).includes(p.event.severity)) {
        await db.transaction((tx) => openTicket(tx, p));
      }
    }
  }
  for (const { id, event } of over) await closeTicket(id, event, now);
}

type Event = typeof events.$inferSelect;

async function openTicket(tx: Tx, { event, info, key }: { event: Event; info: Info; key: string }) {
  // It may have ended, or someone may have said "I'm on it", since we looked.
  const [fresh] = await tx.select().from(events).where(eq(events.id, event.id)).for("update");
  if (!fresh || fresh.resolvedAt) return;
  const { workspaceId, siteId } = event;
  const [site] = siteId ? await tx.select({ name: sites.name }).from(sites).where(eq(sites.id, siteId)) : [];
  const [previous] = await tx.select({ id: tickets.id, number: tickets.number }).from(tickets)
    .where(and(eq(tickets.workspaceId, workspaceId), sql`starts_with(${tickets.sourceKey}, ${`${info.key}@`})`)).orderBy(sql`${tickets.number} desc`).limit(1);
  const people = await ticketPeople(tx, workspaceId, siteId);
  const onIt = people.find((p) => p.id === fresh.ackedBy)?.id ?? null;
  const assigneeId = onIt ?? (await routeTicket(tx, workspaceId, siteId, info.ticket.type, people));
  const { source, type, href, label } = info.ticket;
  const urgent = event.severity === "critical";
  const ticket = await insertTicket(tx, {
    workspaceId, siteId, type, source, sourceKey: key, sourceEventId: event.id, assigneeId, previousTicketId: previous?.id,
    title: info.short.slice(0, 200), status: onIt ? "in_progress" : "new", priority: urgent ? "urgent" : "normal",
    description: [info.text, `See more under [${label}](${href}).`, ...(previous ? [`This happened before, see #${previous.number}.`] : [])].join("\n\n"),
  }, null);
  await runHooks(tx, workspaceId, "ticketOpened", factsOf(ticket, people), null, null, (l) => saveLink(tx, ticket, null, l));
  await notifyPeople(tx, ticket, people, { actorId: null, text: info.text, about: { kind: "created", title: "The monitor opened" }, news: [{ userId: assigneeId, kind: "assigned", title: "Assigned to you:" }] });
  if (urgent && source === "monitoring") {
    await emitEvent(tx, {
      workspaceId, module: "tickets", type: "tickets.urgent_ticket", siteId: siteId ?? undefined, dedupeKey: `tickets.urgent:${ticket.id}`,
      payload: { ticketType: ticket.type, number: ticket.number, title: ticket.title, site: site?.name ?? null, text: info.text, assignee: people.find((p) => p.id === assigneeId)?.name ?? null },
    });
  }
}

/** The same problem was reported again, for example because it got worse. */
async function follow(tx: Tx, ticketId: string, event: Event) {
  const [t] = await tx.select().from(tickets).where(eq(tickets.id, ticketId)).for("update");
  if (!t) return;
  const worse = event.severity === "critical" && t.priority !== "urgent" && t.status !== "done";
  await tx.update(tickets).set({ sourceEventId: event.id, ...(worse && { priority: "urgent" as const }) }).where(eq(tickets.id, ticketId));
  if (!worse) return;
  await tellModules(tx, t, { ...t, priority: "urgent" }, await ticketPeople(tx, t.workspaceId, t.siteId), null);
  await tx.insert(ticketEvents).values({ workspaceId: t.workspaceId, ticketId, kind: "priority", value: "urgent" });
  await logTicket(tx, t, null, "ticket.update", { priority: { from: t.priority, to: "urgent" } });
}

const solved = (workspaceId: string) =>
  db
    .select({ id: tickets.id, event: events })
    .from(tickets)
    .innerJoin(events, eq(events.id, tickets.sourceEventId))
    .where(and(eq(tickets.workspaceId, workspaceId), isNull(tickets.sourceClosedAt), sql`${events.resolvedAt} is not null`));

async function closeTicket(id: string, event: Event, now: Date) {
  const info = infoOf(event, now);
  await db.transaction(async (tx) => {
    const [t] = await tx.select().from(tickets).where(and(eq(tickets.id, id), eq(tickets.sourceEventId, event.id), isNull(tickets.sourceClosedAt))).for("update");
    if (!t) return;
    await tx.update(tickets).set({ sourceClosedAt: now }).where(eq(tickets.id, id));
    // "I'm on it" ends the alert of news such as "the registrar changed", but then the work only starts.
    if (!info || (event.ackedAt && eventDef(event.module, event.type)?.closeOnAck)) return;
    await tx.insert(ticketComments).values({ workspaceId: t.workspaceId, ticketId: id, body: info.solved(event.resolvedAt!) });
    if (t.status === "done") return;
    const done = await setStatus(tx, t, null, "done");
    const people = await ticketPeople(tx, t.workspaceId, t.siteId);
    await tellModules(tx, t, done, people, null);
    const news = (await watchersOf(tx, id)).map((userId) => ({ userId, kind: "status" as const, title: "Solved:" }));
    if (news.length) await notifyPeople(tx, done, people, { actorId: null, news, text: info.solved(event.resolvedAt!) });
  });
}

/** "I'm on it" on a problem also takes its ticket. */
export async function takeTicket(tx: Tx, user: CurrentUser, event: EventFacts) {
  const from = TYPES.find((t) => t.type === event.type)?.module;
  const info = from && infoOf({ ...event, module: from }, new Date());
  if (!info) return;
  const [t] = await tx.select().from(tickets).where(and(eq(tickets.workspaceId, user.workspace.id), eq(tickets.sourceKey, keyOf(info)))).for("update");
  if (!t || t.status === "done") return;
  const people = await ticketPeople(tx, t.workspaceId, t.siteId);
  if (!people.some((p) => p.id === user.id)) return;
  if (t.assigneeId !== user.id) {
    await tx.update(tickets).set({ assigneeId: user.id }).where(eq(tickets.id, t.id));
    await tx.insert(ticketEvents).values({ workspaceId: t.workspaceId, ticketId: t.id, actorId: user.id, kind: "assignee", value: user.id });
    await logTicket(tx, t, { id: user.id, label: user.email, ip: user.ip }, "ticket.assign", { assignee: { from: t.assigneeId, to: user.id } });
  }
  const taken = { ...t, assigneeId: user.id };
  await tellModules(tx, t, t.status === "new" ? await setStatus(tx, taken, user, "in_progress") : taken, people, user);
}

/** Someone's ticket is about a problem that is open: from now on it is the ticket of that problem, and ends with it. When the problem has one already, they point at each other. */
export async function attachToProblem(user: CurrentUser, number: number, eventId: string) {
  return db.transaction(async (tx) => {
    const t = await findTicket(tx, user, number, { may: "reply", lock: true });
    const [event] = await tx.select().from(events).where(and(eq(events.id, eventId), eq(events.workspaceId, t.workspaceId), isNull(events.resolvedAt))).for("update");
    const info = event && event.siteId === t.siteId ? infoOf(event, new Date()) : null;
    if (!info) throw new UserError("This problem is over.");
    if (t.sourceEventId === event!.id) return `Ticket #${t.number} is about it already.`;
    const [other] = await tx.select({ id: tickets.id, number: tickets.number, title: tickets.title }).from(tickets).where(and(eq(tickets.workspaceId, t.workspaceId), eq(tickets.sourceKey, keyOf(info))));
    if (other || t.sourceKey || t.status === "done") {
      if (!other) throw new UserError("This ticket is about something else.");
      await linkToTicket(tx, user, t.id, { kind: "ticket", refId: other.id, title: `#${other.number} ${other.title}`, href: `/tickets/${other.number}` });
      await linkToTicket(tx, user, other.id, { kind: "ticket", refId: t.id, title: `#${t.number} ${t.title}`, href: `/tickets/${t.number}` });
      await logTicket(tx, t, { id: user.id, label: user.email, ip: user.ip }, "ticket.attach", { ticket: other.number });
      return `Tied to ticket #${other.number}, which is about this problem.`;
    }
    await tx.update(tickets).set({ sourceKey: keyOf(info), sourceEventId: event!.id }).where(eq(tickets.id, t.id));
    await logTicket(tx, t, { id: user.id, label: user.email, ip: user.ip }, "ticket.attach", { problem: info.short });
    return "Tied. The ticket closes by itself when the problem is over.";
  });
}

/** The number of the ticket of each of these alerts, for the problem cards. */
export async function ticketsOfEvents(workspaceId: string, eventIds: string[]): Promise<Record<string, number>> {
  if (!eventIds.length) return {};
  const rows = await db.select({ eventId: tickets.sourceEventId, number: tickets.number }).from(tickets).where(and(eq(tickets.workspaceId, workspaceId), inArray(tickets.sourceEventId, eventIds)));
  return Object.fromEntries(rows.map((r) => [r.eventId!, r.number]));
}

