import type { ModuleHooks } from "@/core/modules/types";
import { recordTicket } from "./service";

export const worklogHooks: ModuleHooks = { key: "worklog", workDone: recordTicket };
