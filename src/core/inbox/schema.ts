import { index, pgTable, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";

/** News for one person, behind the bell in the top bar. */
export const inboxItems = pgTable(
  "inbox_items",
  {
    id: id(),
    workspaceId: workspaceId(),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    /** Needed to see it: someone who lost the access doesn't see old news about it either. */
    permission: text().notNull(),
    siteId: uuid().references(() => sites.id),
    /** Decides the icon: "assigned", "reply", "turn", "mention", "due". */
    kind: text().notNull(),
    title: text().notNull(),
    body: text().notNull().default(""),
    href: text().notNull(),
    /** What it is about, such as a ticket. Opening that marks everything about it as read. */
    subjectId: uuid(),
    readAt: ts(),
    createdAt: createdAt(),
  },
  (t) => [index().on(t.userId, t.readAt, t.createdAt), index().on(t.subjectId)],
);
