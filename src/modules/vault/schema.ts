import { sql } from "drizzle-orm";
import { boolean, check, index, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import { teams } from "@/core/teams/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import { ACCESS_STATUSES, ACCOUNT_KINDS, SITE_ROLES, VAULT_ACTIONS } from "./constants";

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
    ip: text(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.workspaceId, t.createdAt), index().on(t.userId, t.createdAt), index().on(t.itemId, t.createdAt)],
);
