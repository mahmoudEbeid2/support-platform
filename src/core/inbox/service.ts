import { and, desc, eq, gt, inArray, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, type Executor } from "@/core/db/client";
import { mayAck } from "@/core/events/inbox";
import { events } from "@/core/events/schema";
import { ALARM_CATEGORIES } from "@/core/notifications/categories";
import { can, type CurrentUser } from "@/core/permissions/can";
import { sites } from "@/core/sites/schema";
import { permissionDefs } from "@/registry";
import type { InboxTab } from "./constants";
import { inboxItems } from "./schema";
import { tellInbox } from "./signal";

const SHOWN = 20;
/** On the page of its own. */
export const PAGE_SHOWN = 300;

export type NewInboxItem = Omit<typeof inboxItems.$inferInsert, "id" | "createdAt" | "readAt">;
export const addToInbox = async (tx: Executor, items: NewInboxItem[]) => {
  if (!items.length) return;
  await tx.insert(inboxItems).values(items);
  await tellInbox(tx, items[0]!.workspaceId, items.map((i) => i.userId));
};

/** Only what this person may still open. */
function mine(user: CurrentUser) {
  const allowed = [...permissionDefs.keys()].filter((p) => can(user, p));
  return and(
    eq(inboxItems.workspaceId, user.workspace.id),
    eq(inboxItems.userId, user.id),
    allowed.length ? inArray(inboxItems.permission, allowed) : sql`false`,
    user.siteScope === "all" ? undefined : or(isNull(inboxItems.siteId), user.siteIds.size ? inArray(inboxItems.siteId, [...user.siteIds]) : sql`false`),
  );
}

async function read(user: CurrentUser, where: SQL | undefined, order: SQL[], limit: number) {
  const rows = await db
    .select({ item: inboxItems, site: { id: sites.id, name: sites.name }, event: { module: events.module, type: events.type, siteId: events.siteId, ackedAt: events.ackedAt, resolvedAt: events.resolvedAt } })
    .from(inboxItems)
    .leftJoin(sites, eq(sites.id, inboxItems.siteId))
    .leftJoin(events, eq(events.id, inboxItems.eventId))
    .where(and(mine(user), where))
    .orderBy(...order)
    .limit(limit);
  return rows.map(({ item: i, site, event }) => ({
    id: i.id, kind: i.kind, category: i.category, severity: i.severity, title: i.title, body: i.body, href: i.href, unread: !i.readAt, at: i.createdAt.toISOString(),
    site: site?.name ?? null, siteId: i.siteId,
    /** Someone is on it, or it is solved. */
    over: Boolean(event?.ackedAt ?? event?.resolvedAt),
    /** Set while someone still has to say "I'm on it". */
    ack: event && i.eventId && !event.ackedAt && !event.resolvedAt && mayAck(user, event.module, event) ? i.eventId : null,
  }));
}
export type InboxItem = Awaited<ReturnType<typeof read>>[number];

const inTab = (tab: InboxTab) => (tab === "all" ? undefined : tab === "mentions" ? eq(inboxItems.kind, "mention") : eq(inboxItems.category, tab));

/** An alarm that nobody heard for this long doesn't start again by itself. */
const ALARM_HOURS = 12;

/** What is critical, not opened, and nobody is on it: the open tabs ring until this is empty. */
const alarms = (user: CurrentUser) =>
  db
    .select({ id: inboxItems.id, category: inboxItems.category })
    .from(inboxItems)
    .leftJoin(events, eq(events.id, inboxItems.eventId))
    .where(and(
      mine(user), isNull(inboxItems.readAt), eq(inboxItems.severity, "critical"), inArray(inboxItems.category, [...ALARM_CATEGORIES]),
      gt(inboxItems.createdAt, sql`now() - make_interval(hours => ${ALARM_HOURS})`), isNull(events.ackedAt), isNull(events.resolvedAt),
    ))
    .limit(20);

export async function getInbox(user: CurrentUser, tab: InboxTab = "all") {
  const [items, [count], ringing] = await Promise.all([
    // The unread ones first, or an old one could never be found.
    read(user, inTab(tab), [sql`${inboxItems.readAt} is not null`, desc(inboxItems.createdAt)], SHOWN),
    db
      .select({
        unread: sql<number>`count(*)::int`,
        tickets: sql<number>`(count(distinct ${inboxItems.subjectId}) filter (where ${inboxItems.category} = 'tickets'))::int`,
      })
      .from(inboxItems)
      .where(and(mine(user), isNull(inboxItems.readAt))),
    alarms(user),
  ]);
  return {
    unread: count!.unread,
    /** Tickets with something unread. */
    tickets: count!.tickets,
    alarms: ringing,
    items,
  };
}
export type Inbox = Awaited<ReturnType<typeof getInbox>>;

/** Everything, the newest first, for the page of its own. */
export const listInbox = (user: CurrentUser) => read(user, undefined, [desc(inboxItems.createdAt)], PAGE_SHOWN);

/** One, everything about one thing, or all of them. */
export async function markRead(user: CurrentUser, what: { id: string } | { subjectId: string } | { eventId: string } | "all") {
  const read = await db
    .update(inboxItems)
    .set({ readAt: new Date() })
    .where(and(eq(inboxItems.workspaceId, user.workspace.id), eq(inboxItems.userId, user.id), isNull(inboxItems.readAt), what === "all" ? undefined : "id" in what ? eq(inboxItems.id, what.id) : "eventId" in what ? eq(inboxItems.eventId, what.eventId) : eq(inboxItems.subjectId, what.subjectId)))
    .returning({ id: inboxItems.id });
  // The other tabs and devices of this person count again.
  if (read.length) await tellInbox(db, user.workspace.id, [user.id]);
}

export async function unreadAbout(user: CurrentUser, subjectId: string) {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(inboxItems).where(and(mine(user), eq(inboxItems.subjectId, subjectId), isNull(inboxItems.readAt)));
  return row!.n;
}

/** What has something unread, for a dot in a list. */
export async function unreadSubjects(user: CurrentUser) {
  const rows = await db.selectDistinct({ id: inboxItems.subjectId }).from(inboxItems).where(and(mine(user), isNull(inboxItems.readAt)));
  return new Set(rows.flatMap((r) => r.id ?? []));
}
