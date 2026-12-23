import { PgBoss } from "pg-boss";
import type { JobDef } from "@/core/modules/types";

export interface JobPayload {
  workspaceId: string;
  siteId?: string;
  triggeredBy: string;
}

export const queueOptions = (def: JobDef) => ({
  // One queued + one active per workspace, so runs never overlap or pile up.
  policy: "stately" as const,
  expireInSeconds: def.timeoutSeconds + 30,
  retryLimit: def.retries,
  retryDelay: 30,
  retryBackoff: true,
  deleteAfterSeconds: 24 * 60 * 60,
});

export const singletonKey = (p: Pick<JobPayload, "workspaceId" | "siteId">) =>
  p.siteId ? `${p.workspaceId}:${p.siteId}` : p.workspaceId;

// The pg-boss schema is created by `db:migrate`, never on start.
export function createBoss(role: "web" | "worker" | "migrate") {
  const boss = new PgBoss({
    connectionString: process.env.DATABASE_URL!,
    max: role === "worker" ? 5 : 2,
    migrate: role === "migrate",
    createSchema: role === "migrate",
    supervise: role === "worker",
    schedule: role === "worker",
  });
  boss.on("error", (err) => console.error("[pg-boss]", err.message));
  return boss;
}

const g = globalThis as unknown as { __boss?: Promise<PgBoss> };

/** Send-only instance for the web app. */
export function webBoss() {
  g.__boss ??= createBoss("web")
    .start()
    .catch((err) => {
      g.__boss = undefined; // Try again on the next click.
      throw err;
    });
  return g.__boss;
}
