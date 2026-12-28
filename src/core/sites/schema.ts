import { sql } from "drizzle-orm";
import { boolean, customType, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { id, timestamps, ts } from "@/core/db/columns";
import { clients } from "@/core/clients/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import { LINK_TYPES, RESPONSIBILITIES, STAGES } from "./constants";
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
