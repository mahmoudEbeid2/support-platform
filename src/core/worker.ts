import { lt } from "drizzle-orm";
import { db } from "@/core/db/client";
import { checkStaleJobs } from "@/core/jobs/runner";
import type { ModuleWorker } from "@/core/modules/types";
import { authTokens, loginAttempts } from "@/core/users/schema";

const DAY = 86_400_000;

export const coreWorker = (startedAt: Date): ModuleWorker => ({
  key: "core",
  handlers: {
    "core.watchdog": ({ workspaceId }) => checkStaleJobs(workspaceId, startedAt),
    // Short-lived login data only. History tables are never touched.
    "core.cleanup": async () => {
      const attempts = await db.delete(loginAttempts).where(lt(loginAttempts.at, new Date(Date.now() - DAY)));
      const tokens = await db.delete(authTokens).where(lt(authTokens.expiresAt, new Date(Date.now() - 7 * DAY)));
      return { processed: (attempts.rowCount ?? 0) + (tokens.rowCount ?? 0), errors: [] };
    },
  },
});
