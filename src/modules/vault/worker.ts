import type { ModuleWorker } from "@/core/modules/types";
import { testAllLogins } from "./login/service";
import { refreshQuotas } from "./quota";

export const vaultWorker: ModuleWorker = { key: "vault", handlers: { "vault.quotas": (ctx) => refreshQuotas(ctx), "vault.logins": (ctx) => testAllLogins(ctx) } };
