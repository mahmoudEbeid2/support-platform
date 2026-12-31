import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, primaryKey, text, unique, uuid } from "drizzle-orm/pg-core";
import { id, timestamps, ts, createdAt } from "@/core/db/columns";
import { events } from "@/core/events/schema";
import type { Target } from "@/core/recipients/targets";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import { CHANNELS, NEWS_CATEGORIES, SEVERITIES, TICKET_TYPES } from "./categories";

/** Who hears about what, and how. */
export const notificationRules = pgTable(
  "notification_rules",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Of a rule that every workspace starts with. It can be changed and turned off, but not deleted. */
    key: text(),
    name: text().notNull().default(""),
    category: text({ enum: NEWS_CATEGORIES }).notNull(),
    /** Empty: everything in the category. */
    kinds: text().array().notNull().default(sql`'{}'::text[]`),
    /** Of news about tickets: only these types. Null: all of them. */
    ticketTypes: text({ enum: TICKET_TYPES }).array(),
    minSeverity: text({ enum: SEVERITIES }).notNull().default("info"),
    /** Dates that come closer: only from this many days before. */
    maxDays: integer(),
    targets: jsonb().$type<Target[]>().notNull().default([]),
    channels: text({ enum: CHANNELS }).array().notNull().default(sql`'{}'::text[]`),
    siteScope: text({ enum: ["all", "sites"] }).notNull().default("all"),
    siteIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    enabled: boolean().notNull().default(true),
    /** Nobody said "I'm on it" for this long: the others hear about it too. */
    escalateMinutes: integer(),
    escalateTargets: jsonb().$type<Target[]>().notNull().default([]),
    ...timestamps(),
  },
  (t) => [unique().on(t.workspaceId, t.key), index().on(t.workspaceId, t.category)],
);

/** For one site: other people than in the rules of the category. */
export const notificationRuleOverrides = pgTable(
  "notification_rule_overrides",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: uuid()
      .notNull()
      .references(() => sites.id),
    category: text({ enum: NEWS_CATEGORIES }).notNull(),
    targets: jsonb().$type<Target[]>().notNull(),
    ...timestamps(),
  },
  (t) => [unique().on(t.siteId, t.category)],
);

/** Someone else hears about the event at this time, unless a person took it before. */
export const eventEscalations = pgTable(
  "event_escalations",
  {
    id: id(),
    workspaceId: workspaceId(),
    eventId: uuid()
      .notNull()
      .references(() => events.id),
    ruleId: uuid()
      .notNull()
      .references(() => notificationRules.id, { onDelete: "cascade" }),
    dueAt: ts().notNull(),
    doneAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.eventId, t.ruleId), index().on(t.doneAt, t.dueAt)],
);

/** What a person switched off for themselves. */
export const notificationMutes = pgTable(
  "notification_mutes",
  {
    workspaceId: workspaceId(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    category: text({ enum: NEWS_CATEGORIES }).notNull(),
    channel: text({ enum: CHANNELS }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.userId, t.category, t.channel] })],
);
