import { pgTable, text, unique } from "drizzle-orm/pg-core";
import { id, timestamps, ts } from "@/core/db/columns";
import { workspaceId } from "@/core/workspaces/schema";

export const clients = pgTable(
  "clients",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    slug: text().notNull(),
    contactEmail: text(),
    externalId: text(),
    notes: text().notNull().default(""),
    archivedAt: ts(),
    ...timestamps(),
  },
  (t) => [unique().on(t.workspaceId, t.slug)],
);
