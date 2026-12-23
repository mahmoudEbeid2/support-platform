import { boolean, jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "@/core/db/columns";

export const workspaces = pgTable("workspaces", {
  id: id(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  timezone: text().notNull().default("Africa/Cairo"),
  ...timestamps(),
});

/** Tenant column, shared by every workspace-owned table. */
export const workspaceId = () =>
  uuid()
    .notNull()
    .references(() => workspaces.id);

export const workspaceModules = pgTable(
  "workspace_modules",
  {
    workspaceId: workspaceId(),
    module: text().notNull(),
    enabled: boolean().notNull().default(true),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.module] })],
);

export const workspaceSettings = pgTable(
  "workspace_settings",
  {
    workspaceId: workspaceId(),
    namespace: text().notNull(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.namespace] })],
);
