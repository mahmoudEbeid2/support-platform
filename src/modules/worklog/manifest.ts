import type { EventFacts, EventTypeDef, ModuleManifest, ProblemInfo } from "@/core/modules/types";
import { formatDate } from "@/ui/format";
import { worklogDefaults, worklogSettingsSchema, type WorklogSettings } from "./config";

/** Without how long it has been: the card says since when. */
const words = (p: Record<string, unknown>) => {
  const last = p.last ? `The last one was on ${formatDate(String(p.last), "UTC", false)}.` : "None was ever logged.";
  return { title: `No ${p.kind} update for ${p.months} month${p.months === 1 ? "" : "s"}`, text: last };
};

const overdue: EventTypeDef = {
  severity: "warning", readPermission: "worklog.read", ackPermission: "worklog.write", kind: "worklog.overdue", path: (e) => `/sites/${e.siteId}/work-log`,
  problem: ({ payload: p, siteId, id }: EventFacts): ProblemInfo => {
    const { title, text } = words(p);
    return { key: `work:${p.kind}:${siteId}`, occurrence: id, title, short: title, text, solved: () => "Updated" };
  },
  render: (e, { link }) => ({
    title: `🟡 ${e.site?.domain ?? "A site"}: ${words(e.payload).title}`,
    lines: [words(e.payload).text],
    actions: e.site ? [{ label: "Open the work log", href: link(`/sites/${e.site.id}/work-log`) }] : [],
  }),
};

export const worklogManifest: ModuleManifest<WorklogSettings> = {
  key: "worklog",
  name: "Work log",
  permissions: [
    { key: "worklog.read", label: "View the work log", siteScoped: true },
    { key: "worklog.write", label: "Log work, and change your own entries", siteScoped: true },
    { key: "worklog.manage", label: "Change everyone's entries, and the reminders", siteScoped: true },
  ],
  defaultGrants: {
    admin: ["worklog.read", "worklog.write", "worklog.manage"],
    developer: ["worklog.read", "worklog.write", "worklog.manage"],
    designer: ["worklog.read", "worklog.write"],
  },
  nav: [],
  siteTabs: [{ key: "work-log", label: "Work log", permission: "worklog.read", order: 40 }],
  kinds: { "worklog.overdue": { category: "tickets", label: "No design or technical update for a while" } },
  events: { "worklog.design_overdue": overdue, "worklog.technical_overdue": overdue },
  jobs: [{ key: "worklog.reminders", label: "Work log reminders", cron: "30 8 * * *", timeoutSeconds: 300, retries: 2 }],
  settings: { schema: worklogSettingsSchema, defaults: worklogDefaults },
};
