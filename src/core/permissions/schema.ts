import { boolean, pgTable, primaryKey, text, unique, uuid } from "drizzle-orm/pg-core";
import { id, timestamps } from "@/core/db/columns";
import { workspaceId } from "@/core/workspaces/schema";

export const roles = pgTable(
  "roles",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    /** Set on seeded roles only; they can be edited but not deleted. */
    systemKey: text(),
    /** Owners hold every permission, whatever role_permissions says. */
    isOwner: boolean().notNull().default(false),
    siteScope: text({ enum: ["all", "assigned"] }).notNull().default("all"),
    ...timestamps(),
  },
  (t) => [unique().on(t.workspaceId, t.name)],
);

export const rolePermissions = pgTable(
  "role_permissions",
  {
    workspaceId: workspaceId(),
    roleId: uuid()
      .notNull()
      .references(() => roles.id, { onDelete: "cascade" }),
    permission: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.roleId, t.permission] })],
);
