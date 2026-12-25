import { index, integer, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps, ts } from "@/core/db/columns";
import { clients } from "@/core/clients/schema";
import { roles } from "@/core/permissions/schema";
import { workspaceId } from "@/core/workspaces/schema";

export const users = pgTable("users", {
  id: id(),
  /** Always lowercase. */
  email: text().notNull().unique(),
  name: text().notNull().default(""),
  passwordHash: text(),
  /** Bumping it invalidates every session of this user. */
  sessionVersion: integer().notNull().default(1),
  emailVerifiedAt: ts(),
  disabledAt: ts(),
  /** The private chat with our bot. Set by the person, with a link that works once. */
  telegramChatId: text(),
  ...timestamps(),
});

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    roleId: uuid()
      .notNull()
      .references(() => roles.id),
    clientId: uuid().references(() => clients.id),
    status: text({ enum: ["active", "disabled"] }).notNull().default("active"),
    ...timestamps(),
  },
  (t) => [unique().on(t.workspaceId, t.userId), index().on(t.userId), index().on(t.roleId)],
);

export const invitations = pgTable(
  "invitations",
  {
    id: id(),
    workspaceId: workspaceId(),
    email: text().notNull(),
    roleId: uuid()
      .notNull()
      .references(() => roles.id),
    clientId: uuid().references(() => clients.id),
    tokenHash: text().notNull().unique(),
    expiresAt: ts().notNull(),
    acceptedAt: ts(),
    revokedAt: ts(),
    invitedBy: uuid().references(() => users.id),
    ...timestamps(),
  },
  (t) => [index().on(t.workspaceId, t.email)],
);

/** Magic links, password resets and codes to connect Telegram. Only the SHA-256 of the token is stored. */
export const authTokens = pgTable("auth_tokens", {
  id: id(),
  userId: uuid()
    .notNull()
    .references(() => users.id),
  kind: text({ enum: ["magic", "reset", "telegram", "code", "session"] }).notNull(),
  tokenHash: text().notNull().unique(),
  expiresAt: ts().notNull(),
  usedAt: ts(),
  createdAt: createdAt(),
});

/** Rolling window for rate limits. Keys look like `login:ip:1.2.3.4`. */
export const loginAttempts = pgTable(
  "login_attempts",
  { id: id(), key: text().notNull(), at: createdAt() },
  (t) => [index().on(t.key, t.at)],
);
