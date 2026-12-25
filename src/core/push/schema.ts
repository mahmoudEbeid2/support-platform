import { index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { id, timestamps, ts } from "@/core/db/columns";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";

/** A browser or phone that gets push notifications of one person. */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid().notNull().references(() => users.id),
    /** Where the browser's own service takes messages for it. One browser has one, whoever signs in there. */
    endpoint: text().notNull().unique(),
    /** What a message is closed with, as JSON. */
    keysEnc: text().notNull(),
    /** Our public key when it was made. It only takes messages signed with that one. */
    serverKey: text().notNull(),
    name: text().notNull(),
    lastUsedAt: ts(),
    lastError: text(),
    ...timestamps(),
  },
  (t) => [index().on(t.userId)],
);
