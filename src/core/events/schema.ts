import { index, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import type { EmailFailure } from "@/core/notifications/email/deliver";
import { EMAIL_PROVIDERS } from "@/core/notifications/email/config";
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
    /** Emails: who sent it. */
    provider: text({ enum: EMAIL_PROVIDERS }),
    /** Emails: who failed in the last attempt, and why. Also when the fallback then worked. */
    failures: jsonb().$type<EmailFailure[]>(),
    /** Emails: only with this provider, and only once. For testing it alone. */
    onlyProvider: text({ enum: EMAIL_PROVIDERS }),
    /** Emails: set while a provider has it. Still there later means the worker died, and nobody knows if it was sent. */
    trying: text({ enum: EMAIL_PROVIDERS }),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.eventId, t.channel, t.recipient), index().on(t.status, t.nextAttemptAt)],
);
