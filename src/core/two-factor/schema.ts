import { integer, pgTable, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps, ts } from "@/core/db/columns";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";

/** The second step of signing in. It belongs to the person, like the password, and not to a workspace. */
export const userTotp = pgTable("user_totp", {
  id: id(),
  userId: uuid().notNull().unique().references(() => users.id),
  /** In use. Null until the first code was right. */
  secretEnc: text(),
  /** Shown as a QR code and not confirmed yet. The one in use keeps working until then. */
  pendingEnc: text(),
  enabledAt: ts(),
  /** The 30 seconds of the last code that was used: a code works once. */
  lastStep: integer().notNull().default(0),
  ...timestamps(),
});

/** Only the SHA-256, like every other token. They are long and random. */
export const userBackupCodes = pgTable(
  "user_backup_codes",
  { id: id(), userId: uuid().notNull().references(() => users.id), codeHash: text().notNull(), usedAt: ts(), createdAt: createdAt() },
  (t) => [unique().on(t.userId, t.codeHash)],
);

/** What one person may do on top of their role. Only permissions that say `perPerson`. */
export const memberPermissions = pgTable(
  "member_permissions",
  { id: id(), workspaceId: workspaceId(), userId: uuid().notNull().references(() => users.id), permission: text().notNull(), grantedBy: uuid().references(() => users.id), createdAt: createdAt() },
  (t) => [unique().on(t.workspaceId, t.userId, t.permission)],
);
