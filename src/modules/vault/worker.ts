import type { ModuleWorker } from "@/core/modules/types";
import { runMany } from "./cleanup/many-work";
import { runCleanups, runPreviews } from "./cleanup/work";
import { testAllLogins } from "./login/service";
import { checkAllSpam, runSpamTests } from "./spam/service";
import { refreshQuotas } from "./quota";

export const vaultWorker: ModuleWorker = { key: "vault", handlers: { "vault.quotas": (ctx) => refreshQuotas(ctx), "vault.logins": (ctx) => testAllLogins(ctx), "vault.spam": (ctx) => checkAllSpam(ctx) }, loops: [{ name: "spam-tests", seconds: 4, run: (workspaceId) => runSpamTests(workspaceId) },
  // Apart, so a look doesn't wait for the work on another mailbox.
  { name: "cleanup-previews", seconds: 2, run: (workspaceId) => runPreviews(workspaceId) }, { name: "cleanups", seconds: 3, run: (workspaceId) => runCleanups(workspaceId) },
  // Each one takes a mailbox of another mail server, so there are two at once at most.
  { name: "cleanup-runs-1", seconds: 2, run: (workspaceId) => runMany(workspaceId) }, { name: "cleanup-runs-2", seconds: 2, run: (workspaceId) => runMany(workspaceId) }] };
