import { boolean, index, integer, jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { createdAt, id, timestamps, ts } from "@/core/db/columns";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { workspaceId } from "@/core/workspaces/schema";

export type JobError = { siteId?: string; message: string };

export const jobSettings = pgTable(
  "job_settings",
  {
    workspaceId: workspaceId(),
    job: text().notNull(),
    paused: boolean().notNull().default(false),
    pausedBy: uuid().references(() => users.id),
    ...timestamps(),
  },
  (t) => [primaryKey({ columns: [t.workspaceId, t.job] })],
);

export const jobRuns = pgTable(
  "job_runs",
  {
    id: id(),
    workspaceId: workspaceId(),
    job: text().notNull(),
    status: text({ enum: ["running", "success", "partial", "failed"] }).notNull().default("running"),
    startedAt: createdAt(),
    finishedAt: ts(),
    durationMs: integer(),
    itemsProcessed: integer().notNull().default(0),
    errors: jsonb().$type<JobError[]>().notNull().default([]),
    /** `schedule` or the id of the user who pressed "Run now". */
    triggeredBy: text().notNull().default("schedule"),
    siteId: uuid().references(() => sites.id),
  },
  (t) => [index().on(t.workspaceId, t.job, t.startedAt)],
);

export const workerHeartbeats = pgTable("worker_heartbeats", {
  workerId: text().primaryKey(),
  lastSeenAt: ts().notNull(),
  startedAt: ts().notNull(),
});
