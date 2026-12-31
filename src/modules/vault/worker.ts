import type { ModuleWorker } from "@/core/modules/types";
import { testAllLogins } from "./login/service";
import { checkAllSpam, runSpamTests } from "./spam/service";
import { refreshQuotas } from "./quota";

export const vaultWorker: ModuleWorker = { key: "vault", handlers: { "vault.quotas": (ctx) => refreshQuotas(ctx), "vault.logins": (ctx) => testAllLogins(ctx), "vault.spam": (ctx) => checkAllSpam(ctx) }, loops: [{ name: "spam-tests", seconds: 4, run: (workspaceId) => runSpamTests(workspaceId) }] };
