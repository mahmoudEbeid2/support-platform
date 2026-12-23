import type { ModuleManifest } from "@/core/modules/types";

// Phase 1 registers the permissions only, so roles can be set up now.
// Nav, tabs, jobs, events and settings arrive with the checks in phase 2.
export const monitoringManifest: ModuleManifest = {
  key: "monitoring",
  name: "Monitoring",
  permissions: [
    { key: "monitoring.read", label: "View monitoring", siteScoped: true },
    { key: "monitoring.settings", label: "Change check settings", siteScoped: true },
    { key: "monitoring.ack", label: "Acknowledge events and set baselines", siteScoped: true },
    { key: "monitoring.renewals.manage", label: "Manage renewals", siteScoped: true },
  ],
  defaultGrants: {
    admin: ["monitoring.read", "monitoring.settings", "monitoring.ack", "monitoring.renewals.manage"],
    developer: ["monitoring.read", "monitoring.settings", "monitoring.ack", "monitoring.renewals.manage"],
    designer: ["monitoring.read"],
    client: ["monitoring.read"],
  },
  nav: [],
  siteTabs: [],
  events: {},
  jobs: [],
};
