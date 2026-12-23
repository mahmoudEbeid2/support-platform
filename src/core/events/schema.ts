import { index, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";

export const events = pgTable(
  "events",
  {
    id: id(),
    workspaceId: workspaceId(),
    module: text().notNull(),
    type: text().notNull(),
    severity: text({ enum: ["info", "warning", "critical"] }).notNull(),
    siteId: uuid().references(() => sites.id),
    payload: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    dedupeKey: text().notNull(),
    createdAt: createdAt(),
    ackedAt: ts(),
    ackedBy: uuid().references(() => users.id),
    /** Set by the system when the problem is over. */
    resolvedAt: ts(),
  },
  (t) => [
    unique().on(t.workspaceId, t.dedupeKey),
    index().on(t.workspaceId, t.createdAt),
    index().on(t.siteId, t.createdAt),
  ],
);

/** Outbox: written in the same transaction as the event, sent by the worker. */
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    workspaceId: workspaceId(),
    eventId: uuid()
      .notNull()
      .references(() => events.id),
    channel: text({ enum: ["email", "telegram"] }).notNull(),
    recipient: text().notNull(),
    status: text({ enum: ["pending", "sent", "failed"] }).notNull().default("pending"),
    attempts: integer().notNull().default(0),
    nextAttemptAt: createdAt(),
    sentAt: ts(),
    error: text(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.eventId, t.channel, t.recipient), index().on(t.status, t.nextAttemptAt)],
);
