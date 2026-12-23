import type { EventRecord, EventTypeDef, ModuleManifest } from "@/core/modules/types";
import { checkLabel } from "./checks/meta";
import { monitoringDefaults, monitoringSettingsSchema, type MonitoringSettings } from "./config";
import { duration } from "./duration";

type RenderCtx = Parameters<EventTypeDef["render"]>[1];

const siteName = (e: EventRecord) => e.site?.domain ?? "A site";
const time = (v: unknown) => new Date(String(v));
const lasted = (e: EventRecord) => duration(time(e.payload.until).getTime() - time(e.payload.since).getTime());
const openSite = (e: EventRecord, { link }: RenderCtx) =>
  e.site ? [{ label: "Open site", href: link(`/sites/${e.site.id}/monitoring`) }] : [];
const openDashboard = ({ link }: RenderCtx) => [{ label: "Open monitoring", href: link("/monitoring") }];

const alert = { readPermission: "monitoring.read", ackPermission: "monitoring.ack" } as const;
const notice = { severity: "info", readPermission: "monitoring.read" } as const;

export const monitoringManifest: ModuleManifest<MonitoringSettings> = {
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
  nav: [{ label: "Monitoring", href: "/monitoring", icon: "activity", permission: "monitoring.read", order: 5 }],
  siteTabs: [{ key: "monitoring", label: "Monitoring", permission: "monitoring.read", order: 10 }],
  events: {
    "monitoring.site_down": {
      ...alert,
      severity: "critical",
      render: (e, ctx) => ({
        title: `🔴 ${siteName(e)} is down`,
        lines: [
          `Check: ${checkLabel(e.payload.check)} — ${e.payload.cause}${Number(e.payload.attempts) > 1 ? ` (${e.payload.attempts} attempts)` : ""}`,
          `Since: ${ctx.date(time(e.payload.since))}`,
        ],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.site_up": {
      ...notice,
      render: (e, ctx) => ({
        title: `🟢 ${siteName(e)} is back after ${lasted(e)}`,
        lines: [`Down from ${ctx.date(time(e.payload.since))} to ${ctx.date(time(e.payload.until))}`],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.check_failing": {
      ...alert,
      severity: "warning",
      render: (e, ctx) => ({
        title: `🟡 ${siteName(e)}: ${checkLabel(e.payload.check)} problem`,
        lines: [`Check: ${checkLabel(e.payload.check)} — ${e.payload.cause}`, `Since: ${ctx.date(time(e.payload.since))}`],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.check_recovered": {
      ...notice,
      render: (e, ctx) => ({
        title: `🟢 ${siteName(e)}: ${checkLabel(e.payload.check)} is fine again`,
        lines: [`The problem lasted ${lasted(e)}.`],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.site_blocked": {
      ...alert,
      severity: "warning",
      render: (e, ctx) => ({
        title: `🟡 ${siteName(e)} blocks our checks`,
        lines: [
          String(e.payload.cause),
          `Since: ${ctx.date(time(e.payload.since))}`,
          "Until this is solved, we can't tell if the site is up or down.",
        ],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.site_unblocked": {
      ...notice,
      render: (e, ctx) => ({
        title: `🟢 ${siteName(e)} answers our checks again`,
        lines: [`It blocked us for ${lasted(e)}.`],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.reminder": {
      ...alert,
      severity: "warning",
      render: (e, ctx) => {
        const open = (e.payload.incidents ?? []) as { check: string; cause: string; since: string }[];
        const status = e.payload.status === "down" ? "is still down" : "still has open problems";
        return {
          title: `${e.payload.status === "down" ? "🔴" : "🟡"} Reminder: ${siteName(e)} ${status}`,
          lines: [
            ...open.map((i) => `${checkLabel(i.check)} — ${i.cause} (since ${ctx.date(time(i.since))})`),
            ...(e.payload.status === "blocked" ? ["The site blocks our requests now, so we can't tell if it is back."] : []),
          ],
          actions: openSite(e, ctx),
        };
      },
    },
    "monitoring.monitor_network_issue": {
      ...alert,
      severity: "critical",
      render: (e, ctx) => ({
        title: "🔴 The monitoring server has a network problem",
        lines: [
          `${e.payload.failed} of ${e.payload.checked} sites failed together, and so did our control URLs.`,
          "The problem is most likely on our side. No site was marked as down, and checks can't be trusted until it is solved.",
          `Since: ${ctx.date(time(e.payload.since))}`,
        ],
        actions: openDashboard(ctx),
      }),
    },
    "monitoring.monitor_network_recovered": {
      ...notice,
      render: (e, ctx) => ({
        title: "🟢 The monitoring server's network is back",
        lines: [`The problem lasted ${lasted(e)}. Sites are being checked again.`],
        actions: openDashboard(ctx),
      }),
    },
  },
  jobs: [
    {
      key: "monitoring.uptime", label: "Uptime checks", cron: "*/5 * * * *",
      perSite: true, staleAfterMinutes: 15, timeoutSeconds: 600, retries: 0,
    },
    { key: "monitoring.cleanup", label: "Monitoring cleanup", cron: "45 3 * * *", timeoutSeconds: 300, retries: 2 },
  ],
  settings: { schema: monitoringSettingsSchema, defaults: monitoringDefaults },
};
