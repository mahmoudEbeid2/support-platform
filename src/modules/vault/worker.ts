import type { ModuleWorker } from "@/core/modules/types";
import { refreshQuotas } from "./quota";

export const vaultWorker: ModuleWorker = { key: "vault", handlers: { "vault.quotas": (ctx) => refreshQuotas(ctx) } };
