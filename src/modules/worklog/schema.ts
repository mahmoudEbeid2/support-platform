import { date, index, integer, jsonb, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import { WORK_TYPES } from "./constants";

export interface WorkLink { label: string; url: string }

export const workLogEntries = pgTable(
  "work_log_entries",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: uuid()
      .notNull()
      .references(() => sites.id),
    type: text({ enum: WORK_TYPES }).notNull(),
    title: text().notNull(),
    description: text().notNull().default(""),
    doneAt: date({ mode: "string" }).notNull(),
    /** Null when we only saw that something changed on the site. */
    authorId: uuid().references(() => users.id),
    /** What wrote it down. */
    source: text({ enum: ["manual", "ticket", "detected", "link", "redesign"] }).notNull().default("manual"),
    durationMinutes: integer(),
    links: jsonb().$type<WorkLink[]>().notNull().default([]),
    /** Of another module, so without a foreign key. One entry for each ticket. */
    ticketId: uuid(),
    ticketNumber: integer(),
    ...timestamps(),
  },
  (t) => [unique().on(t.workspaceId, t.ticketId), index().on(t.siteId, t.type, t.doneAt)],
);

/** The reminders of one site. Null is the default of the workspace, 0 is off. */
export const workLogSiteSettings = pgTable("work_log_site_settings", {
  siteId: uuid()
    .primaryKey()
    .references(() => sites.id),
  workspaceId: workspaceId(),
  designMonths: integer(),
  technicalMonths: integer(),
  ...timestamps(),
});
