import { sql } from "drizzle-orm";
import {
  boolean, index, integer, jsonb, numeric, pgTable, primaryKey, text, unique, uniqueIndex, uuid,
} from "drizzle-orm/pg-core";
import type { PageFinding } from "@/core/pages/findings";
import { createdAt, id, timestamps, ts } from "@/core/db/columns";
import type { ContactValues } from "./contact/kinds";
import type { ReachResult } from "./reach/words";
import type { SpreadResult } from "./spread/words";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";

type Json = Record<string, unknown>;
const siteId = () =>
  uuid()
    .notNull()
    .references(() => sites.id);
const sitePk = () =>
  uuid()
    .primaryKey()
    .references(() => sites.id);

export const siteState = pgTable("site_state", {
  siteId: sitePk(),
  workspaceId: workspaceId(),
  status: text({ enum: ["up", "down", "blocked", "unknown"] }).notNull().default("unknown"),
  downSince: ts(),
  blockedSince: ts(),
  consecutiveFailures: integer().notNull().default(0),
  lastHttpStatus: integer(),
  lastMs: integer(),
  lastError: text(),
  lastCheckedAt: ts(),
});

export const checkState = pgTable(
  "check_state",
  {
    siteId: siteId(),
    check: text().notNull(),
    workspaceId: workspaceId(),
    status: text({ enum: ["ok", "failing", "unknown"] }).notNull().default("unknown"),
    since: ts(),
    consecutiveFailures: integer().notNull().default(0),
    lastResult: jsonb().$type<Json>(),
    lastCheckedAt: ts(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.check] })],
);

export const checkResults = pgTable(
  "check_results",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: siteId(),
    check: text().notNull(),
    ok: boolean().notNull(),
    httpStatus: integer(),
    ms: integer(),
    error: text(),
    at: createdAt(),
  },
  (t) => [index().on(t.siteId, t.check, t.at), index().on(t.at)],
);

export const incidents = pgTable(
  "incidents",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: siteId(),
    kind: text().notNull(),
    cause: text().notNull().default(""),
    /** The pages it is about, as many as we keep. Null: it is about the whole site. */
    findings: jsonb().$type<{ total: number; pages: PageFinding[] }>(),
    startedAt: createdAt(),
    resolvedAt: ts(),
    lastRemindedAt: ts(),
    /** Someone said it never happened, for example when our own network failed. It doesn't count as downtime. */
    falseAlarmAt: ts(),
    falseAlarmBy: uuid().references(() => users.id),
  },
  (t) => [
    uniqueIndex("incidents_open_uq").on(t.siteId, t.kind).where(sql`resolved_at is null`),
    index().on(t.workspaceId, t.startedAt),
  ],
);

export const siteCheckSettings = pgTable(
  "site_check_settings",
  {
    siteId: siteId(),
    check: text().notNull(),
    workspaceId: workspaceId(),
    enabled: boolean().notNull().default(true),
    config: jsonb().$type<Json>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.check] })],
);

export const domainInfo = pgTable("domain_info", {
  siteId: sitePk(),
  workspaceId: workspaceId(),
  domain: text().notNull(),
  expiresAt: ts(),
  manualExpiresAt: ts(),
  source: text({ enum: ["rdap", "whois", "manual"] }),
  statuses: text().array().notNull().default([]),
  transferLocked: boolean(),
  nameservers: text().array().notNull().default([]),
  registrar: text(),
  raw: text(),
  rawCachedAt: ts(),
  checkedAt: ts(),
  error: text(),
});

/** Who runs what for a site. `*Raw` is what we saw, and the name next to it comes from `providers.ts`. */
export const siteProviders = pgTable("site_providers", {
  siteId: sitePk(),
  workspaceId: workspaceId(),
  /** What the detected values belong to. */
  domain: text().notNull(),
  host: text().notNull(),
  registrar: text(),
  registrarRaw: text(),
  registrarIanaId: text(),
  registrarUrl: text(),
  reseller: text(),
  resellerRaw: text(),
  hostingOrg: text(),
  hostingRaw: text(),
  hostingIp: text(),
  hostingAsn: integer(),
  hostingCountry: text(),
  behindProxy: boolean().notNull().default(false),
  dnsProvider: text(),
  dnsRaw: text().array(),
  emailProvider: text(),
  /** Empty: the domain has no email. Null: never seen. */
  emailRaw: text().array(),
  error: text(),
  checkedAt: ts(),
  registrarManual: text(),
  hostingManual: text(),
  dnsManual: text(),
  emailManual: text(),
  /** Which account is used there. Never a password. */
  registrarNotes: text(),
  hostingNotes: text(),
  dnsNotes: text(),
  emailNotes: text(),
  /** Where we pay for the domain. Only people write it, and never a password. */
  payAt: text(),
  payLogin: text(),
  payUrl: text(),
  payNotes: text(),
});

/** Who owns an address. Public data, the same for every workspace. */
export const ipInfo = pgTable("ip_info", {
  ip: text().primaryKey(),
  org: text(),
  network: text(),
  asn: integer(),
  asName: text(),
  country: text(),
  checkedAt: ts().notNull(),
});

export const sslInfo = pgTable("ssl_info", {
  siteId: sitePk(),
  workspaceId: workspaceId(),
  validTo: ts(),
  issuer: text(),
  isValid: boolean(),
  error: text(),
  checkedAt: ts(),
});

export const renewals = pgTable(
  "renewals",
  {
    id: id(),
    workspaceId: workspaceId(),
    kind: text({ enum: ["hosting", "theme_license", "email", "other"] }).notNull(),
    name: text().notNull(),
    renewsAt: ts().notNull(),
    cost: numeric({ precision: 12, scale: 2 }),
    currency: text(),
    ownerId: uuid().references(() => users.id),
    siteId: uuid().references(() => sites.id),
    notes: text().notNull().default(""),
    archivedAt: ts(),
    ...timestamps(),
  },
  (t) => [index().on(t.workspaceId, t.renewsAt)],
);

/** The last expiry date we judged, so we notice when it moves. */
export const expiryState = pgTable(
  "expiry_state",
  {
    workspaceId: workspaceId(),
    kind: text({ enum: ["domain", "ssl", "renewal"] }).notNull(),
    /** Registrable domain, site id or renewal id. */
    refId: text().notNull(),
    expiresAt: ts().notNull(),
    source: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.kind, t.refId] })],
);

/** What the hourly checks saw last. "Intentional change" copies `data` to the baseline. */
export const snapshots = pgTable(
  "snapshots",
  {
    siteId: siteId(),
    kind: text({ enum: ["sitemap", "woo", "dns", "noindex", "wordpress", "contact"] }).notNull(),
    workspaceId: workspaceId(),
    data: jsonb().$type<Json>().notNull(),
    /** Small numbers and lists for the pages; `data` can be megabytes. */
    summary: jsonb().$type<Json>().notNull().default({}),
    takenAt: ts().notNull(),
  },
  (t) => [primaryKey({ columns: [t.siteId, t.kind] })],
);

export const baselines = pgTable(
  "baselines",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: siteId(),
    kind: text({ enum: ["sitemap", "woo", "dns"] }).notNull(),
    data: jsonb().$type<Json>().notNull(),
    setAt: createdAt(),
    /** Null when the system took the first snapshot. */
    setBy: uuid().references(() => users.id),
  },
  (t) => [unique().on(t.siteId, t.kind)],
);

/** The right contact info of a site. The daily check compares its pages with this. */
export const contactProfiles = pgTable("contact_profiles", {
  siteId: sitePk(),
  workspaceId: workspaceId(),
  emails: text().array().notNull().default([]),
  phones: text().array().notNull().default([]),
  whatsapp: text().array().notNull().default([]),
  address: text().notNull().default(""),
  social: text().array().notNull().default([]),
  /** `kind:value` of extra ones that are fine. */
  ignored: text().array().notNull().default([]),
  /** What we found on a new site. Nobody has confirmed it, so nothing is compared with it. */
  suggested: jsonb().$type<ContactValues>(),
  updatedBy: uuid().references(() => users.id),
  ...timestamps(),
});

/** Every "Is it really down?". */
export const reachChecks = pgTable(
  "reach_checks",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: siteId(),
    /** The ticket it was asked from. Another module's, so only its id. */
    ticketId: uuid(),
    userId: uuid().references(() => users.id),
    verdict: text({ enum: ["up", "partly", "down", "unsure"] }).notNull(),
    result: jsonb().$type<ReachResult>().notNull(),
    /** The other countries were asked for this one. Otherwise their answer is from a moment before. */
    asked: boolean().notNull().default(false),
    at: createdAt(),
  },
  (t) => [index().on(t.siteId, t.at)],
);

/** What the public DNS servers said about each site the last time. */
export const dnsSpread = pgTable("dns_spread", {
  siteId: sitePk(),
  workspaceId: workspaceId(),
  result: jsonb().$type<SpreadResult>().notNull(),
  at: ts().notNull(),
  /** A change of the address that isn't everywhere yet. */
  changedAt: ts(),
  /** Until then we look every hour. */
  trackUntil: ts(),
  /** Other answers someone said are fine. */
  fine: text().array().notNull().default([]),
});
