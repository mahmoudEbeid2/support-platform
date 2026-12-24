import type { ModuleWorker } from "@/core/modules/types";
import { syncAllReminders } from "./service";

export const worklogWorker: ModuleWorker = { key: "worklog", handlers: { "worklog.reminders": ({ workspaceId }) => syncAllReminders(workspaceId) } };
