import { boolean, index, integer, pgTable, primaryKey, text, unique, uuid, type AnyPgColumn } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps, ts } from "@/core/db/columns";
import { events } from "@/core/events/schema";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import { EVENT_KINDS, PRIORITIES, SOURCES, TICKET_STATUSES, TICKET_TYPES } from "./constants";

const userId = () => uuid().references(() => users.id);

export const tickets = pgTable(
  "tickets",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Counts up inside a workspace, shown with a # in front. */
    number: integer().notNull(),
    siteId: uuid().references(() => sites.id),
    type: text({ enum: TICKET_TYPES }).notNull(),
    title: text().notNull(),
    description: text().notNull().default(""),
    status: text({ enum: TICKET_STATUSES }).notNull().default("new"),
    /** Whose turn it is, while the status is `waiting`. Null then: it waits on the client. */
    waitingOnUserId: userId(),
    assigneeId: userId(),
    /** Null when the system opened it. */
    requesterId: userId(),
    priority: text({ enum: PRIORITIES }).notNull().default("normal"),
    /** A day, saved as its midnight in UTC. */
    dueAt: ts(),
    labels: text().array().notNull().default([]),
    clientVisible: boolean().notNull().default(false),
    source: text({ enum: SOURCES }).notNull().default("manual"),
    /** Which problem opened it. The same problem never opens a second one. */
    sourceKey: text(),
    /** The alert it is about. Its end closes the ticket. */
    sourceEventId: uuid().references(() => events.id),
    /** When the end of the problem was written down here, so it closes a ticket only once. */
    sourceClosedAt: ts(),
    /** The last ticket about the same problem, when it came back. */
    previousTicketId: uuid().references((): AnyPgColumn => tickets.id),
    doneAt: ts(),
    ...timestamps(),
  },
  (t) => [
    unique().on(t.workspaceId, t.number),
    unique().on(t.workspaceId, t.sourceKey),
    index().on(t.workspaceId, t.status),
    index().on(t.siteId),
    index().on(t.workspaceId, t.siteId, t.status, t.type),
  ],
);

/** The last number of each workspace. Its row is locked while a ticket is made, so two never get the same one. */
export const ticketCounters = pgTable("ticket_counters", {
  workspaceId: workspaceId().primaryKey(),
  last: integer().notNull(),
});

const ticketId = () =>
  uuid()
    .notNull()
    .references(() => tickets.id);

/** People who want to hear about a ticket, besides those who are on it already. */
export const ticketWatchers = pgTable(
  "ticket_watchers",
  {
    workspaceId: workspaceId(),
    ticketId: ticketId(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.ticketId, t.userId] })],
);

export const ticketComments = pgTable(
  "ticket_comments",
  {
    id: id(),
    workspaceId: workspaceId(),
    ticketId: ticketId(),
    /** Null for the system. */
    authorId: userId(),
    /** Markdown. Empty after it was deleted. */
    body: text().notNull(),
    /** Only for people who see internal notes. */
    internal: boolean().notNull().default(false),
    deletedAt: ts(),
    deletedBy: userId(),
    ...timestamps(),
  },
  (t) => [index().on(t.ticketId, t.createdAt)],
);

/** The files themselves are on disk, see `core/files`. */
export const ticketAttachments = pgTable(
  "ticket_attachments",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Null while its message is still being written. */
    ticketId: uuid().references(() => tickets.id),
    commentId: uuid().references(() => ticketComments.id),
    fileName: text().notNull(),
    /** What the file really is, not what the browser said. */
    mime: text().notNull(),
    size: integer().notNull(),
    storageKey: text().notNull().unique(),
    uploadedBy: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.ticketId), index().on(t.uploadedBy)],
);

/** What a ticket is about besides its site: a chat message, a design. The other modules make them, so only an address is kept. */
export const ticketLinks = pgTable(
  "ticket_links",
  {
    id: id(),
    workspaceId: workspaceId(),
    ticketId: ticketId(),
    kind: text().notNull(),
    /** Its id in the other module. */
    refId: uuid(),
    title: text().notNull(),
    /** A page of this app. */
    href: text().notNull(),
    createdBy: userId(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.ticketId, t.kind, t.refId)],
);

/** What changed, shown between the messages. */
export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: id(),
    workspaceId: workspaceId(),
    ticketId: ticketId(),
    /** Null for the system. */
    actorId: userId(),
    kind: text({ enum: EVENT_KINDS }).notNull(),
    /** The new value: a status, a priority, a user id or a date. */
    value: text(),
    /** With the status `waiting`: on whom. */
    waitingOnUserId: userId(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.ticketId, t.createdAt)],
);
