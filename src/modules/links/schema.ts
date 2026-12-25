import { sql } from "drizzle-orm";
import { boolean, check, date, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import { teams } from "@/core/teams/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import { FILE_ROLES, HEALTH_STATES, LINK_KINDS, LINK_STATUSES } from "./constants";
import { PAGE_STATUSES } from "./redesign-status";
import { SOURCES, type SourceMeta } from "./source";

export const links = pgTable(
  "links",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Null: for the whole workspace, such as our own templates. */
    siteId: uuid().references(() => sites.id),
    type: text({ enum: LINK_KINDS }).notNull(),
    name: text().notNull(),
    status: text({ enum: LINK_STATUSES }).notNull().default("current"),
    isPinned: boolean().notNull().default(false),
    /** Only for the people in `link_access`, and Owners. */
    private: boolean().notNull().default(false),
    /** Of its current version. */
    source: text({ enum: SOURCES }).notNull(),
    sourceMeta: jsonb().$type<SourceMeta>().notNull().default({}),
    /** An account of the vault, which is another module. */
    sourceAccountId: uuid(),
    createdBy: uuid().references(() => users.id),
    health: text({ enum: HEALTH_STATES }).notNull().default("unknown"),
    /** In a row. One failure says nothing. */
    healthFailures: integer().notNull().default(0),
    healthNote: text(),
    healthCheckedAt: ts(),
    /** Since when it doesn't open. */
    brokenSince: ts(),
    archivedAt: ts(),
    ...timestamps(),
  },
  (t) => [
    index().on(t.workspaceId, t.siteId),
    // One "Homepage" at a time is the current design.
    uniqueIndex("links_one_current_design").on(t.workspaceId, sql`coalesce(${t.siteId}::text, '')`, sql`lower(${t.name})`).where(sql`${t.type} = 'design' and ${t.status} = 'current'`),
  ],
);

const linkId = () =>
  uuid()
    .notNull()
    .references(() => links.id);

export const linkVersions = pgTable(
  "link_versions",
  {
    id: id(),
    workspaceId: workspaceId(),
    linkId: linkId(),
    /** v1, v2… */
    number: integer().notNull(),
    url: text().notNull(),
    /** What changed. */
    note: text().notNull().default(""),
    /** Of another module, so without a foreign key. */
    ticketId: uuid(),
    ticketNumber: integer(),
    isCurrent: boolean().notNull().default(false),
    review: text({ enum: ["none", "waiting", "approved"] }).notNull().default("none"),
    reviewedBy: uuid().references(() => users.id),
    reviewedAt: ts(),
    /** Its id at the source, when it was imported from there. */
    externalId: text(),
    createdBy: uuid().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.linkId, t.number), unique().on(t.linkId, t.externalId), uniqueIndex("link_versions_one_current").on(t.linkId).where(sql`${t.isCurrent}`)],
);

export const linkAccess = pgTable(
  "link_access",
  {
    id: id(),
    workspaceId: workspaceId(),
    linkId: linkId(),
    userId: uuid().references(() => users.id),
    teamId: uuid().references(() => teams.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.linkId, t.userId), unique().on(t.linkId, t.teamId), index().on(t.userId), index().on(t.teamId), check("link_access_one", sql`num_nonnulls(${t.userId}, ${t.teamId}) = 1`)],
);

/** Pictures of a version: the preview, before and after. The files are on disk, see `core/files`. */
export const linkFiles = pgTable(
  "link_files",
  {
    id: id(),
    workspaceId: workspaceId(),
    role: text({ enum: FILE_ROLES }).notNull(),
    /** Null while the dialog is still open. */
    linkId: uuid().references(() => links.id),
    versionId: uuid().references(() => linkVersions.id),
    fileName: text().notNull(),
    mime: text().notNull(),
    size: integer().notNull(),
    storageKey: text().notNull().unique(),
    /** Null: the daily check made it. */
    uploadedBy: uuid().references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.linkId), index().on(t.versionId)],
);

export const redesigns = pgTable(
  "redesigns",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: uuid()
      .notNull()
      .references(() => sites.id),
    title: text().notNull(),
    ownerId: uuid().references(() => users.id),
    /** A day. */
    dueOn: date(),
    status: text({ enum: ["running", "finished", "stopped"] }).notNull().default("running"),
    endedAt: ts(),
    createdBy: uuid().references(() => users.id),
    ...timestamps(),
  },
  (t) => [index().on(t.workspaceId, t.siteId), uniqueIndex("redesigns_one_running").on(t.siteId).where(sql`${t.status} = 'running'`)],
);

export const redesignPages = pgTable(
  "redesign_pages",
  {
    id: id(),
    workspaceId: workspaceId(),
    redesignId: uuid()
      .notNull()
      .references(() => redesigns.id),
    name: text().notNull(),
    /** Where it is now. */
    currentUrl: text(),
    linkId: uuid().references(() => links.id),
    assigneeId: uuid().references(() => users.id),
    status: text({ enum: PAGE_STATUSES }).notNull().default("waiting_design"),
    notes: text().notNull().default(""),
    position: integer().notNull().default(0),
    /** The first time. It is in the work log since then. */
    liveAt: ts(),
    ...timestamps(),
  },
  (t) => [index().on(t.redesignId), index().on(t.linkId)],
);
