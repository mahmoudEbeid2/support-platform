import type { ModuleWorker } from "@/core/modules/types";
import { refreshDomains } from "./domain/refresh";
import { runHourly } from "./hourly/run";
import { cleanupResults, runUptime } from "./uptime";

export const monitoringWorker: ModuleWorker = {
  key: "monitoring",
  handlers: {
    "monitoring.uptime": (ctx) => runUptime(ctx),
    "monitoring.hourly": (ctx) => runHourly(ctx),
    "monitoring.whois_refresh": (ctx) => refreshDomains(ctx),
    "monitoring.cleanup": (ctx) => cleanupResults(ctx),
  },
};
