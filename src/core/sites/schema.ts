import { sql } from "drizzle-orm";
import { bigint, boolean, customType, index, integer, jsonb, pgTable, primaryKey, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps, ts } from "@/core/db/columns";
import { clients } from "@/core/clients/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import { DELETION_STATUSES, LINK_TYPES, RESPONSIBILITIES, STAGES } from "./constants";
import type { Discovery } from "./discovery";
import type { PartStates } from "./onboarding/parts";

export const sites = pgTable(
  "sites",
  {
    id: id(),
    workspaceId: workspaceId(),
    clientId: uuid().references(() => clients.id),
    name: text().notNull(),
    /** Hostname without `www.`, e.g. `shop.example.com.tr`. */
    domain: text().notNull(),
    /** What gets renewed at the registrar, e.g. `example.com.tr`. */
    registrableDomain: text().notNull(),
    url: text().notNull(),
    finalHost: text(),
    sitemapUrl: text(),
    platform: text({ enum: ["wordpress", "other"] }),
    hasWoocommerce: boolean().notNull().default(false),
    notes: text().notNull().default(""),
    externalId: text(),
    status: text({ enum: ["active", "paused"] }).notNull().default("active"),
    stage: text({ enum: STAGES }).notNull().default("live"),
    archivedAt: ts(),
    /** Last auto-discovery result, as found (before manual overrides). */
    discovery: jsonb().$type<Discovery>(),
    /** Fields from v1 that have no place here. */
    legacy: jsonb().$type<Record<string, unknown>>(),
    ...timestamps(),
  },
  (t) => [
    uniqueIndex("sites_active_domain_uq").on(t.workspaceId, t.domain).where(sql`archived_at is null`),
    index().on(t.clientId),
  ],
);

/** Getting the data of a new site, or of one that goes live. The last run of each site. */
export const siteOnboarding = pgTable(
  "site_onboarding",
  {
    siteId: uuid()
      .primaryKey()
      .references(() => sites.id),
    workspaceId: workspaceId(),
    /** What an older run still writes is ignored. */
    run: uuid().notNull(),
    /** Who hears when it is ready. */
    startedBy: uuid().references(() => users.id),
    startedAt: ts().notNull(),
    /** The sites of one import, which give one message together. */
    batch: uuid(),
    parts: jsonb().$type<PartStates>().notNull().default({}),
    /** Null: it isn't in the queue yet. */
    queuedAt: ts(),
    finishedAt: ts(),
    /** Someone doesn't want to see what failed any more. */
    hiddenAt: ts(),
    notified: boolean().notNull().default(false),
  },
  (t) => [index().on(t.batch), index("site_onboarding_open_ix").on(t.startedAt).where(sql`finished_at is null`)],
);

const bytes = customType<{ data: Buffer }>({ dataType: () => "bytea" });

/** Our copy of the icon of a site, so a browser never has to ask the site for it. Without `data`: none was found. */
export const siteIcons = pgTable("site_icons", {
  siteId: uuid()
    .primaryKey()
    .references(() => sites.id),
  workspaceId: workspaceId(),
  data: bytes(),
  contentType: text(),
  sourceUrl: text(),
  /** Changes with the file. */
  version: text(),
  /** The address of the site it was looked for at. */
  siteUrl: text().notNull(),
  checkedAt: ts().notNull(),
});

export const siteLinks = pgTable(
  "site_links",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: uuid()
      .notNull()
      .references(() => sites.id),
    type: text({ enum: LINK_TYPES }).notNull(),
    label: text().notNull().default(""),
    url: text().notNull(),
    color: text(),
    position: integer().notNull().default(0),
    ...timestamps(),
  },
  (t) => [index().on(t.siteId)],
);

export const siteAccess = pgTable(
  "site_access",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: uuid()
      .notNull()
      .references(() => sites.id),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** Read both with `responsibilitiesOf`. This one is only for the release before `responsibilities`, and can go after it. */
    responsibility: text({ enum: RESPONSIBILITIES }),
    responsibilities: text({ enum: RESPONSIBILITIES }).array().notNull().default(sql`'{}'::text[]`),
    ...timestamps(),
  },
  (t) => [unique().on(t.siteId, t.userId), index().on(t.userId)],
);

/** A site that is deleted for good, step by step. It stays afterwards, so it says where the backup is. The site itself is gone then, so no foreign key. */
export const siteDeletions = pgTable(
  "site_deletions",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: uuid().notNull(),
    domain: text().notNull(),
    /** `backup`: the backup container has to act, see `docker/backup.sh`. */
    status: text({ enum: DELETION_STATUSES }).notNull().default("stopping"),
    /** Of the backup, without its extension: the dump is `<name>.dump`, the snapshot `<name>.json`. */
    fileName: text().notNull(),
    requestedBy: uuid()
      .notNull()
      .references(() => users.id),
    ip: text(),
    /** What was deleted, in words, and how many of each. */
    counts: jsonb().$type<Record<string, number>>().notNull().default({}),
    /** Uploads that are still on disk. The rows are gone already. */
    files: text().array().notNull().default(sql`'{}'::text[]`),
    /** Why it stopped. Nothing was deleted then. */
    error: text(),
    attempts: integer().notNull().default(0),
    doneAt: ts(),
    ...timestamps(),
  },
  (t) => [uniqueIndex("site_deletions_one_open").on(t.siteId).where(sql`status not in ('done', 'failed')`)],
);

/** The snapshot on its way to the backup container, which puts the pieces after each other in a file. */
export const siteDeletionParts = pgTable(
  "site_deletion_parts",
  {
    deletionId: uuid()
      .notNull()
      .references(() => siteDeletions.id),
    position: bigint({ mode: "number" }).notNull(),
    body: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.deletionId, t.position] })],
);
