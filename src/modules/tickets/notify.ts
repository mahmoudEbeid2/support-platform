import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { Tx } from "@/core/db/client";
import { events, notifications } from "@/core/events/schema";
import { emitEvent } from "@/core/events/service";
import { addToInbox } from "@/core/inbox/service";
import { emailConfigured } from "@/core/notifications/email/config";
import { sites } from "@/core/sites/schema";
import { ticketPath } from "./constants";
import type { TicketUpdate } from "./manifest";
import type { Person } from "./people";
import type { tickets } from "./schema";

export type Ticket = typeof tickets.$inferSelect;
export type NewsKind = "assigned" | "reply" | "turn" | "mention" | "due";

/** Replies that come this close to each other go out in one email. */
export const GROUP_MINUTES = 5;
const EXCERPT = 400;
export const excerpt = (text: string, length = EXCERPT) => {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > length ? `${flat.slice(0, length - 1).trimEnd()}…` : flat;
};

/** Who has to do something now. */
export const turnOf = (t: Pick<Ticket, "status" | "waitingOnUserId" | "assigneeId">) => (t.status === "done" ? null : t.status === "waiting" ? t.waitingOnUserId : t.assigneeId);

const STRONGEST: NewsKind[] = ["mention", "turn", "assigned", "due", "reply"];
const siteName = async (tx: Tx, siteId: string | null) => (siteId ? ((await tx.select({ domain: sites.domain }).from(sites).where(eq(sites.id, siteId)))[0]?.domain ?? null) : null);

/**
 * Tells people about a ticket: always in the app, and by email only to the one
 * whose turn it is and to those who were mentioned. `news` can name a person
 * more than once; they get the strongest one.
 */
export async function notifyPeople(
  tx: Tx,
  t: Ticket,
  people: Person[],
  o: { actorId: string | null; news: { userId: string | null; kind: NewsKind; title: string }[]; text: string; group: boolean },
) {
  const told = people.flatMap((p) => {
    const own = p.id === o.actorId ? [] : o.news.filter((n) => n.userId === p.id);
    const best = own.sort((a, b) => STRONGEST.indexOf(a.kind) - STRONGEST.indexOf(b.kind))[0];
    return best ? [{ person: p, ...best }] : [];
  });
  await addToInbox(tx, told.map(({ person, kind, title }) => ({
    workspaceId: t.workspaceId, userId: person.id, permission: "tickets.read", siteId: t.siteId, kind,
    title: `${title} #${t.number} ${t.title}`, body: excerpt(o.text, 140), href: ticketPath(t.number), subjectId: t.id,
  })));
  if (!emailConfigured()) return;
  const turn = turnOf(t);
  const site = await siteName(tx, t.siteId);
  for (const { person, kind, title } of told) {
    if (person.id === turn || kind === "mention") await sendUpdate(tx, t, site, person, { what: title, text: excerpt(o.text) }, o.group);
  }
}

const aboutTicket = (ticketId: string) => and(eq(events.type, "tickets.ticket_update"), sql`${events.payload}->>'ticketId' = ${ticketId}`);

/** Adds to the email that is still waiting for its five minutes, or starts a new one. */
async function sendUpdate(tx: Tx, t: Ticket, site: string | null, person: Person, update: TicketUpdate, group: boolean) {
  const email = person.email.toLowerCase();
  if (group) {
    const [waiting] = await tx
      .select({ eventId: events.id })
      .from(notifications)
      .innerJoin(events, eq(events.id, notifications.eventId))
      .where(and(eq(notifications.workspaceId, t.workspaceId), eq(notifications.recipient, email), eq(notifications.status, "pending"), eq(notifications.attempts, 0), gt(notifications.nextAttemptAt, sql`now()`), aboutTicket(t.id)))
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
    to: [{ channel: "email", recipient: email }],
    sendAt: group ? new Date(Date.now() + GROUP_MINUTES * 60_000) : undefined,
  });
}

/** Someone who just answered has seen the news, so the email that still waits would only tell them old things. */
export async function dropWaitingEmails(tx: Tx, ticketId: string, email: string) {
  const waiting = tx.select({ id: notifications.id }).from(notifications).innerJoin(events, eq(events.id, notifications.eventId))
    .where(and(eq(notifications.recipient, email.toLowerCase()), eq(notifications.status, "pending"), eq(notifications.attempts, 0), aboutTicket(ticketId)));
  await tx.delete(notifications).where(inArray(notifications.id, waiting));
}
