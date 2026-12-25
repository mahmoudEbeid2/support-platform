import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { emitEvent, heldUntil, type Recipient } from "@/core/events/service";
import { addToInbox } from "@/core/inbox/service";
import { pushRecipients } from "@/core/push/devices";
import { emailConfigured } from "@/core/settings/sending";
import { routeNews, type Routed } from "@/core/notifications/rules/route";
import { sites } from "@/core/sites/schema";
import { ticketPath } from "./constants";
import type { TicketUpdate } from "./manifest";
import type { Person } from "./people";
import type { tickets } from "./schema";

export type Ticket = typeof tickets.$inferSelect;
export type NewsKind = "assigned" | "reply" | "turn" | "mention" | "due" | "overdue" | "status";

/** Replies that come this close to each other go out in one email. */
export const GROUP_MINUTES = 5;
const EXCERPT = 400;
export const excerpt = (text: string, length = EXCERPT) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1).trimEnd()}…` : flat;
};

/** Who has to do something now. */
export const turnOf = (t: Pick<Ticket, "status" | "waitingOnUserId" | "assigneeId">) => (t.status === "done" ? null : t.status === "waiting" ? t.waitingOnUserId : t.assigneeId);

const STRONGEST: NewsKind[] = ["mention", "turn", "assigned", "overdue", "due", "reply", "status"];
const siteName = async (tx: Tx, siteId: string | null) => (siteId ? ((await tx.select({ domain: sites.domain }).from(sites).where(eq(sites.id, siteId)))[0]?.domain ?? null) : null);

/**
 * Tells people about a ticket. The notification rules decide where it goes.
 * `news` is for the people it concerns, and can name a person more than once;
 * they get the strongest one. `about` is the same thing for everyone else.
 */
export async function notifyPeople(
  tx: Tx,
  t: Ticket,
  people: Person[],
  o: { actorId: string | null; news: { userId: string | null; kind: NewsKind; title: string }[]; about?: { kind: NewsKind | "created"; title: string }; text: string; group: boolean },
) {
  const groups: Record<string, { kind: string; title: string; ids: string[] }> = {};
  const told: string[] = [];
  for (const p of people) {
    const own = p.id === o.actorId ? [] : o.news.filter((n) => n.userId === p.id);
    const best = own.sort((a, b) => STRONGEST.indexOf(a.kind) - STRONGEST.indexOf(b.kind))[0];
    if (!best) continue;
    told.push(p.id);
    (groups[`${best.kind} ${best.title}`] ??= { kind: best.kind, title: best.title, ids: [] }).ids.push(p.id);
  }
  const turn = turnOf(t);
  const site = await siteName(tx, t.siteId);
  const base = { workspaceId: t.workspaceId, siteId: t.siteId, permission: "tickets.read", severity: t.priority === "urgent" ? ("critical" as const) : ("info" as const), except: o.actorId };
  const send = async (kind: string, title: string, to: Omit<Routed, "escalations">) => {
    await addToInbox(tx, to.inApp.map((p) => ({
      workspaceId: t.workspaceId, userId: p.id, permission: "tickets.read", siteId: t.siteId, kind, category: "tickets" as const, severity: base.severity,
      title: `${title} #${t.number} ${t.title}`, body: excerpt(o.text, 140), href: ticketPath(t.number), subjectId: t.id,
    })));
    const update = { what: title, text: excerpt(o.text) };
    if (await emailConfigured(t.workspaceId)) for (const recipient of to.emails) await sendUpdate(tx, t, site, { channel: "email", recipient }, update, o.group);
    for (const recipient of to.chats) await sendUpdate(tx, t, site, { channel: "telegram", recipient }, update, o.group);
    // A phone hears about it now. The next message of the ticket takes its place there.
    for (const device of await pushRecipients(tx, t.workspaceId, to.pushes)) await sendUpdate(tx, t, site, device, update, false);
  };
  for (const { kind, title, ids } of Object.values(groups)) {
    const among = (id: string | null) => (id && ids.includes(id) ? id : null);
    await send(kind, title, await routeNews(tx, { ...base, kind: `tickets.${kind}`, only: "personal", assigneeId: among(t.assigneeId), turnId: among(turn), watcherIds: ids, mentionedIds: kind === "mention" ? ids : [] }));
  }
  if (!o.about) return;
  const rest = await routeNews(tx, { ...base, kind: `tickets.${o.about.kind}`, only: "general" });
  const has = new Set(people.filter((p) => told.includes(p.id)).map((p) => p.email.toLowerCase()));
  await send(o.about.kind, o.about.title, { inApp: rest.inApp.filter((p) => !told.includes(p.id)), emails: rest.emails.filter((e) => !has.has(e)), chats: rest.chats, pushes: rest.pushes.filter((id) => !told.includes(id)) });
}

const aboutTicket = (ticketId: string) => and(eq(events.type, "tickets.ticket_update"), sql`${events.payload}->>'ticketId' = ${ticketId}`);

/** Adds to the message that is still waiting for its five minutes, or starts a new one. */
async function sendUpdate(tx: Tx, t: Ticket, site: string | null, to: Recipient, update: TicketUpdate, group: boolean) {
  if (group) {
    const [waiting] = await tx
      .select({ eventId: events.id })
      .from(notifications)
      .innerJoin(events, eq(events.id, notifications.eventId))
      .where(and(eq(notifications.workspaceId, t.workspaceId), eq(notifications.channel, to.channel), eq(notifications.recipient, to.recipient), eq(notifications.status, "pending"), eq(notifications.attempts, 0), gt(notifications.nextAttemptAt, sql`now()`), aboutTicket(t.id)))
      .limit(1)
      // Locked, so the worker can't send it while we add to it.
      .for("update", { of: notifications });
    if (waiting) {
      await tx.update(events).set({ payload: sql`jsonb_set(${events.payload}, '{updates}', ${events.payload}->'updates' || ${JSON.stringify([update])}::jsonb)` }).where(eq(events.id, waiting.eventId));
      return;
    }
  }
  await emitEvent(tx, {
    workspaceId: t.workspaceId, module: "tickets", type: "tickets.ticket_update", dedupeKey: `tickets.update:${crypto.randomUUID()}`,
    payload: { ticketId: t.id, number: t.number, title: t.title, site, updates: [update] },
    to: [to],
    sendAt: group ? new Date(Date.now() + GROUP_MINUTES * 60_000) : undefined,
    held: await heldUntil(tx, t.workspaceId, t.priority === "urgent" ? "critical" : "info"),
  });
}

/** Someone who just answered has seen the news, so the email that still waits would only tell them old things. */
export async function dropWaitingEmails(tx: Tx, ticketId: string, email: string) {
  const waiting = tx.select({ id: notifications.id }).from(notifications).innerJoin(events, eq(events.id, notifications.eventId))
    .where(and(eq(notifications.recipient, email.toLowerCase()), eq(notifications.status, "pending"), eq(notifications.attempts, 0), aboutTicket(ticketId)));
  await tx.delete(notifications).where(inArray(notifications.id, waiting));
}
