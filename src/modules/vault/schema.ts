import { sql } from "drizzle-orm";
import { boolean, check, doublePrecision, index, integer, jsonb, pgTable, text, unique, uniqueIndex, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import { teams } from "@/core/teams/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import type { IntoTrash } from "./cleanup/find";
import { EVERY, RUN_STATES, type RunSummary, type Scope, type Skipped } from "./cleanup/many";
import { CLEANUP_MODES, CLEANUP_STATES, type CleanupRules, type FolderProgress, type Found } from "./cleanup/words";
import { LOGIN_KINDS, type LoginResult } from "./login/words";
import { TEST_STATES, type SpamCheck, type SpamTest } from "./spam/words";
import { ACCESS_STATUSES, ACCOUNT_KINDS, INCOMING_TYPES, SECURITIES, SITE_ROLES, VAULT_ACTIONS, TOTP_ALGORITHMS } from "./constants";

/** A login somewhere, such as one Hetzner account for eleven sites. */
export const vaultAccounts = pgTable(
  "vault_accounts",
  {
    id: id(),
    workspaceId: workspaceId(),
    kind: text({ enum: ACCOUNT_KINDS }).notNull(),
    name: text().notNull(),
    /** The name of the company, as everywhere in the app: "Hetzner". */
    provider: text().notNull().default(""),
    loginUrl: text(),
    username: text().notNull().default(""),
    /** Encrypted, see `core/secrets/crypto.ts`. Never select these for a list. */
    secretEnc: text(),
    notesEnc: text(),
    ownerId: uuid().references(() => users.id),
    passwordChangedAt: ts(),
    accessStatus: text({ enum: ACCESS_STATUSES }).notNull().default("unknown"),
    /** "The client's old agency has it." */
    accessNote: text().notNull().default(""),
    isCritical: boolean().notNull().default(false),
    /** For how full the mailboxes are: "https://server.example.com:2083". */
    cpanelUrl: text(),
    cpanelUser: text(),
    /** Encrypted. */
    apiTokenEnc: text(),
    archivedAt: ts(),
    ...timestamps(),
  },
  (t) => [index().on(t.workspaceId, t.name)],
);

export const vaultAccountSites = pgTable(
  "vault_account_sites",
  {
    id: id(),
    workspaceId: workspaceId(),
    accountId: uuid()
      .notNull()
      .references(() => vaultAccounts.id),
    siteId: uuid()
      .notNull()
      .references(() => sites.id),
    role: text({ enum: SITE_ROLES }).notNull(),
    /** Null: linked automatically, because it was the only match. */
    linkedBy: uuid().references(() => users.id),
    confirmed: boolean().notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.siteId, t.role), index().on(t.accountId)],
);

/** "This site doesn't belong to this account", so it isn't linked by itself again. */
export const vaultLinkRefusals = pgTable(
  "vault_link_refusals",
  {
    id: id(),
    workspaceId: workspaceId(),
    accountId: uuid()
      .notNull()
      .references(() => vaultAccounts.id),
    siteId: uuid()
      .notNull()
      .references(() => sites.id),
    role: text({ enum: SITE_ROLES }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [unique().on(t.siteId, t.role, t.accountId)],
);

/** Who may see the password: a person, or everyone in a team. */
export const vaultAccess = pgTable(
  "vault_access",
  {
    id: id(),
    workspaceId: workspaceId(),
    accountId: uuid()
      .notNull()
      .references(() => vaultAccounts.id),
    userId: uuid().references(() => users.id),
    teamId: uuid().references(() => teams.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.accountId, t.userId),
    unique().on(t.accountId, t.teamId),
    index().on(t.userId),
    index().on(t.teamId),
    check("vault_access_one", sql`num_nonnulls(${t.userId}, ${t.teamId}) = 1`),
  ],
);

/** An email address of one site. It never belongs to another one. */
export const siteMailboxes = pgTable(
  "site_mailboxes",
  {
    id: id(),
    workspaceId: workspaceId(),
    siteId: uuid()
      .notNull()
      .references(() => sites.id),
    /** Lower case. */
    address: text().notNull(),
    provider: text().notNull().default(""),
    webmailUrl: text(),
    username: text().notNull(),
    /** Encrypted, like those of the accounts. */
    secretEnc: text(),
    notesEnc: text(),
    incomingType: text({ enum: INCOMING_TYPES }).notNull().default("imap"),
    incomingHost: text().notNull().default(""),
    incomingPort: integer().notNull().default(993),
    incomingSecurity: text({ enum: SECURITIES }).notNull().default("ssl"),
    outgoingHost: text().notNull().default(""),
    outgoingPort: integer().notNull().default(465),
    outgoingSecurity: text({ enum: SECURITIES }).notNull().default("ssl"),
    passwordChangedAt: ts(),
    /** Megabytes. No limit: null, with a used value. */
    quotaUsedMb: doublePrecision(),
    quotaLimitMb: doublePrecision(),
    quotaSource: text({ enum: ["manual", "cpanel", "imap"] }),
    quotaCheckedAt: ts(),
    quotaError: text(),
    /** What people were told already: 0, 85 or 95. */
    quotaLevel: integer().notNull().default(0),
    /** The last real login with what is saved here. Null: not tested since it was changed. */
    loginTestedAt: ts(),
    loginStatus: text({ enum: ["works", "failed"] }),
    /** The first thing that was wrong. */
    loginError: text({ enum: LOGIN_KINDS }),
    loginResult: jsonb().$type<LoginResult>(),
    /** What the last server that looked at the password said. A server that doesn't answer changes nothing here. */
    loginPassword: text({ enum: ["works", "wrong"] }),
    /** SPF, DKIM and the like, and the blocklists. Null: not checked since it was changed. */
    spamCheckedAt: ts(),
    spamCheck: jsonb().$type<SpamCheck>(),
    /** The last real email to our own inbox. The result stays while the next one runs. */
    spamTestState: text({ enum: TEST_STATES }),
    spamTestAt: ts(),
    spamTest: jsonb().$type<SpamTest>(),
    archivedAt: ts(),
    ...timestamps(),
  },
  (t) => [index().on(t.siteId), uniqueIndex("site_mailboxes_address").on(t.workspaceId, t.address).where(sql`${t.archivedAt} is null`)],
);

/** Addresses and domains that send emails, and the blocklists they were on the last time. Many sites can share one. */
export const mailListings = pgTable(
  "mail_listings",
  {
    id: id(),
    workspaceId: workspaceId(),
    kind: text({ enum: ["ip", "domain"] }).notNull(),
    target: text().notNull(),
    lists: text().array().notNull().default(sql`'{}'::text[]`),
    ...timestamps(),
  },
  (t) => [unique().on(t.workspaceId, t.kind, t.target)],
);

/** Making space in a mailbox: a look first, and then the work, which goes on where it stopped. */
/** A cleanup that comes back by itself. It never deletes for good outside the spam and the trash. */
export const cleanupPolicies = pgTable(
  "cleanup_policies",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    enabled: boolean().notNull().default(true),
    scope: jsonb().$type<Scope>().notNull(),
    rules: jsonb().$type<CleanupRules>().notNull(),
    every: text({ enum: EVERY }).notNull(),
    /** 0 is Sunday. */
    weekday: integer().notNull().default(0),
    monthday: integer().notNull().default(1),
    /** "03:30", in the time zone of the workspace. */
    at: text().notNull(),
    /** It only ever looks. */
    dryRun: boolean().notNull().default(false),
    /** It looked once with these rules. Until then it only looks. */
    tried: boolean().notNull().default(false),
    nextAt: ts(),
    /** It may do what this person may, and no more. */
    savedBy: uuid()
      .notNull()
      .references(() => users.id),
    ...timestamps(),
  },
  (t) => [index().on(t.workspaceId, t.nextAt)],
);

/** Many mailboxes at once. Each one is a row of `mailbox_cleanups`. */
export const cleanupRuns = pgTable(
  "cleanup_runs",
  {
    id: id(),
    workspaceId: workspaceId(),
    policyId: uuid().references(() => cleanupPolicies.id, { onDelete: "set null" }),
    /** As it was called then. Null: a person started it. */
    policyName: text(),
    every: text({ enum: EVERY }),
    /** Or who saved the policy. */
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    state: text({ enum: RUN_STATES }).notNull().default("preview"),
    scope: jsonb().$type<Scope>().notNull(),
    rules: jsonb().$type<CleanupRules>().notNull(),
    what: text().notNull(),
    mode: text({ enum: CLEANUP_MODES }),
    /** It only looks. */
    dry: boolean().notNull().default(false),
    /** Mailboxes that weren't even tried, and why. */
    skipped: jsonb().$type<Skipped[]>().notNull().default([]),
    /** Cleanups that are left out of the copy. */
    off: jsonb().$type<string[]>().notNull().default([]),
    summary: jsonb().$type<RunSummary>(),
    cancelAsked: boolean().notNull().default(false),
    copyState: text({ enum: ["running", "done", "failed"] }),
    copyAt: ts(),
    error: text(),
    expiresAt: ts(),
    finishedAt: ts(),
    ...timestamps(),
  },
  (t) => [
    index().on(t.workspaceId, t.createdAt),
    index().on(t.policyId, t.createdAt),
    // They share mailboxes, so they wait for each other.
    uniqueIndex("cleanup_runs_one_policy").on(t.workspaceId).where(sql`${t.policyName} is not null and ${t.state} in ('preview', 'running')`),
  ],
);

export const mailboxCleanups = pgTable(
  "mailbox_cleanups",
  {
    id: id(),
    workspaceId: workspaceId(),
    mailboxId: uuid()
      .notNull()
      // So the release before this one can still delete a site.
      .references(() => siteMailboxes.id, { onDelete: "cascade" }),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    /** One of many that were started together. */
    runId: uuid().references(() => cleanupRuns.id),
    /** Of a run: the address of the mail server, so only one of its mailboxes is worked on at a time. */
    host: text(),
    /** What it moved there, so a policy for the trash leaves it alone for a while. */
    intoTrash: jsonb().$type<IntoTrash>(),
    state: text({ enum: CLEANUP_STATES }).notNull().default("preview"),
    rules: jsonb().$type<CleanupRules>().notNull(),
    /** The rules in words, for the history. */
    what: text().notNull(),
    /** The login and server it was made with. */
    server: text().notNull(),
    mode: text({ enum: CLEANUP_MODES }),
    /** Without the samples once it is over. */
    found: jsonb().$type<Found>(),
    /** By folder: the exact messages people saw counted, as "1:5,9". Nothing else is touched. Empty once it is over. */
    uids: jsonb().$type<Record<string, string>>(),
    progress: jsonb().$type<FolderProgress[]>().notNull().default([]),
    /** Megabytes. */
    usedMb: doublePrecision(),
    limitMb: doublePrecision(),
    usedAfterMb: doublePrecision(),
    /** Who works on it now, and until when it is theirs. */
    lease: uuid(),
    leaseUntil: ts(),
    /** Not before this. */
    nextAt: ts(),
    /** How often it failed in a row. */
    tries: integer().notNull().default(0),
    cancelAsked: boolean().notNull().default(false),
    /** The download of a copy. */
    copyState: text({ enum: ["running", "done", "failed"] }),
    copyAt: ts(),
    error: text(),
    /** Of a preview. */
    expiresAt: ts(),
    finishedAt: ts(),
    ...timestamps(),
  },
  (t) => [index().on(t.mailboxId, t.createdAt), index().on(t.runId), uniqueIndex("mailbox_cleanups_one_open").on(t.mailboxId).where(sql`${t.state} in ('preview', 'ready', 'running')`)],
);

/** Like `vault_access`, for a mailbox. */
export const mailboxAccess = pgTable(
  "mailbox_access",
  {
    id: id(),
    workspaceId: workspaceId(),
    mailboxId: uuid()
      .notNull()
      .references(() => siteMailboxes.id),
    userId: uuid().references(() => users.id),
    teamId: uuid().references(() => teams.id, { onDelete: "cascade" }),
    createdAt: createdAt(),
  },
  (t) => [
    unique().on(t.mailboxId, t.userId),
    unique().on(t.mailboxId, t.teamId),
    index().on(t.userId),
    index().on(t.teamId),
    check("mailbox_access_one", sql`num_nonnulls(${t.userId}, ${t.teamId}) = 1`),
  ],
);

/** The second factor of an account somewhere else: what an authenticator app would keep. */
export const vaultTotp = pgTable("vault_totp", {
  id: id(),
  workspaceId: workspaceId(),
  accountId: uuid()
    .notNull()
    .unique()
    .references(() => vaultAccounts.id),
  issuer: text().notNull().default(""),
  label: text().notNull().default(""),
  /** Base32, encrypted. */
  secretEnc: text().notNull(),
  algorithm: text({ enum: TOTP_ALGORITHMS }).notNull().default("sha1"),
  digits: integer().notNull().default(6),
  period: integer().notNull().default(30),
  /** Encrypted, as they were typed. */
  backupCodesEnc: text(),
  notifyOwnerOnView: boolean().notNull().default(false),
  ...timestamps(),
});

/** A link that shows a login once. The login itself is read when it is opened, so nothing of it is kept here. */
export const vaultShares = pgTable(
  "vault_shares",
  {
    id: id(),
    workspaceId: workspaceId(),
    itemType: text({ enum: ["account", "mailbox"] }).notNull(),
    itemId: uuid().notNull(),
    tokenHash: text().notNull().unique(),
    /** Of the token and the PIN together, so it can't be guessed from here. */
    pinHash: text(),
    pinTries: integer().notNull().default(0),
    createdBy: uuid()
      .notNull()
      .references(() => users.id),
    expiresAt: ts().notNull(),
    openedAt: ts(),
    /** Taken back, or too many wrong PINs. */
    revokedAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.itemId)],
);

/** Who looked at what. Nothing here is ever changed, and never what was seen. */
export const vaultEvents = pgTable(
  "vault_events",
  {
    id: id(),
    workspaceId: workspaceId(),
    /** Null: someone who opened a share link. */
    userId: uuid().references(() => users.id),
    actor: text().notNull(),
    action: text({ enum: VAULT_ACTIONS }).notNull(),
    itemType: text({ enum: ["account", "mailbox"] }).notNull().default("account"),
    itemId: uuid().notNull(),
    /** As it was called then. */
    itemName: text().notNull(),
    /** What exactly, when the action alone doesn't say it. Never what was seen. */
    detail: text(),
    ip: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId, t.createdAt), index().on(t.userId, t.createdAt), index().on(t.itemId, t.createdAt)],
);
