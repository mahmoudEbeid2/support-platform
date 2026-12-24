import type { ModuleHooks } from "@/core/modules/types";
import { ticketsHooks } from "@/modules/tickets/hooks";
import { worklogHooks } from "@/modules/worklog/hooks";

/** Like `registry.ts`, for code that needs the database. */
export const moduleHooks: ModuleHooks[] = [ticketsHooks, worklogHooks];
