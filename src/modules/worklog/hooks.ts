import type { ModuleHooks } from "@/core/modules/types";
import { recordWork } from "./service";

export const worklogHooks: ModuleHooks = { key: "worklog", workDone: recordWork };
