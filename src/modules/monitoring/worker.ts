import type { ModuleWorker } from "@/core/modules/types";
import { runContacts } from "./contact/run";
import { refreshDomains } from "./domain/refresh";
import { runHourly } from "./hourly/run";
import { onboardSteps } from "./onboard";
import { runSpread } from "./spread/run";
import { cleanupResults, runUptime } from "./uptime";

export const monitoringWorker: ModuleWorker = {
  key: "monitoring",
  onboard: onboardSteps(),
  handlers: {
    "monitoring.uptime": (ctx) => runUptime(ctx),
    "monitoring.hourly": (ctx) => runHourly(ctx),
    "monitoring.dns_spread": (ctx) => runSpread(ctx),
    "monitoring.whois_refresh": (ctx) => refreshDomains(ctx),
    "monitoring.contacts": (ctx) => runContacts(ctx),
    "monitoring.cleanup": (ctx) => cleanupResults(ctx),
  },
};
