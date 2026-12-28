import { boolean, index, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import type { EmailFailure } from "@/core/notifications/email/deliver";
import { EMAIL_PROVIDERS } from "@/core/notifications/email/config";
import { users } from "@/core/users/schema";
import { workspaceId, workspaces } from "@/core/workspaces/schema";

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
    /** The site wasn't live: written down for its own pages, and nobody was told. */
    quiet: boolean().notNull().default(false),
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
    channel: text({ enum: ["email", "telegram", "push"] }).notNull(),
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
    /** Kept back by the quiet hours. */
    heldUntil: ts(),
    /** It went out inside the summary at the end of the quiet hours. The status is `sent`. */
    bundled: boolean().notNull().default(false),
    /** The rule that sent it here, in words, for the end of an email. */
    reason: text(),
    /** Sent because nobody took it in time. */
    escalated: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.eventId, t.channel, t.recipient), index().on(t.status, t.nextAttemptAt)],
);

/** Every message that was handed to a provider, or that could not be: also invitations and sign-in links, which are no event. Never what is in it. */
export const deliveryLog = pgTable(
  "delivery_log",
  {
    id: id(),
    /** Null for an email to someone without a workspace. */
    workspaceId: uuid().references(() => workspaces.id),
    channel: text({ enum: ["email", "telegram", "push"] }).notNull(),
    provider: text(),
    recipient: text().notNull(),
    eventId: uuid().references(() => events.id),
    /** The type of the event, or what kind of email it was. */
    about: text().notNull(),
    status: text({ enum: ["sent", "retry", "failed"] }).notNull(),
    error: text(),
    /** Every provider that was tried and didn't work, also when another one sent it. */
    failures: jsonb().$type<EmailFailure[]>(),
    /** Which attempt this was. */
    attempts: integer().notNull().default(1),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId, t.createdAt), index().on(t.eventId)],
);
