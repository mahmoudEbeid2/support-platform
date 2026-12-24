import { sql } from "drizzle-orm";
import { index, pgTable, primaryKey, text, unique, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps } from "@/core/db/columns";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";
import { TEAM_COLORS, TEAM_ICONS } from "./constants";

export const teams = pgTable(
  "teams",
  {
    id: id(),
    workspaceId: workspaceId(),
    name: text().notNull(),
    icon: text({ enum: TEAM_ICONS }).notNull().default("users"),
    color: text({ enum: TEAM_COLORS }).notNull().default("renewals"),
    description: text().notNull().default(""),
    /** `sites`: news about other sites, or about no site, don't concern this team. */
    siteScope: text({ enum: ["all", "sites"] }).notNull().default("all"),
    siteIds: uuid().array().notNull().default(sql`'{}'::uuid[]`),
    /** The team's own group. Messages for the team then go there once. */
    telegramChatId: text(),
    ...timestamps(),
  },
  (t) => [unique().on(t.workspaceId, t.name)],
);

export const teamMembers = pgTable(
  "team_members",
  {
    workspaceId: workspaceId(),
    teamId: uuid()
      .notNull()
      .references(() => teams.id, { onDelete: "cascade" }),
    userId: uuid()
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.teamId, t.userId] }), index().on(t.userId)],
);
