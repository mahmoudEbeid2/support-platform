import { index, jsonb, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id } from "@/core/db/columns";
import { users } from "@/core/users/schema";
import { workspaces } from "@/core/workspaces/schema";

export const activityLog = pgTable(
  "activity_log",
  {
    id: id(),
    /** Null only for failed logins with an email we don't know. */
    workspaceId: uuid().references(() => workspaces.id),
    actorUserId: uuid().references(() => users.id),
    actorLabel: text().notNull(),
    action: text().notNull(),
    targetType: text(),
    targetId: text(),
    targetName: text(),
    ip: text(),
    data: jsonb().$type<Record<string, unknown>>(),
    createdAt: createdAt(),
  },
  (t) => [
    index().on(t.workspaceId, t.createdAt),
    index().on(t.actorUserId, t.createdAt),
    index().on(t.targetType, t.targetId),
  ],
);
