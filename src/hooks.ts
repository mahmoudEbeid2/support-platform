import type { ModuleHooks } from "@/core/modules/types";
import { chatHooks } from "@/modules/chat/hooks";
import { linksHooks } from "@/modules/links/hooks";
import { monitoringHooks } from "@/modules/monitoring/go-live";
import { ticketsHooks } from "@/modules/tickets/hooks";
import { vaultHooks } from "@/modules/vault/hooks";
import { worklogHooks } from "@/modules/worklog/hooks";

/** Like `registry.ts`, for code that needs the database. */
export const moduleHooks: ModuleHooks[] = [monitoringHooks, ticketsHooks, worklogHooks, vaultHooks, chatHooks, linksHooks];
