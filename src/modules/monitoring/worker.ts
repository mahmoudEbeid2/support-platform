import type { ModuleWorker } from "@/core/modules/types";
import { cleanupResults, runUptime } from "./uptime";

export const monitoringWorker: ModuleWorker = {
  key: "monitoring",
  handlers: {
    "monitoring.uptime": (ctx) => runUptime(ctx),
    "monitoring.cleanup": (ctx) => cleanupResults(ctx),
  },
};
