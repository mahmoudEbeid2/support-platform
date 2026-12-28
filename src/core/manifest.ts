import { z } from "zod";
import type { ModuleManifest } from "@/core/modules/types";
import { EMAIL_PROVIDERS } from "@/core/notifications/email/config";

/** Empty, a numeric chat ID, or a public channel. */
export const telegramChat = z
  .string()
  .trim()
  .regex(/^(-?\d+|@\w+)?$/, "Use a numeric chat ID or @channel")
  .default("");

const time = z.string().regex(/^(([01]\d|2[0-3]):[0-5]\d)?$/, "Use a time such as 08:00").default("");

/** Who has to sign in with a second step. `vault`: whoever may see passwords or codes. */
export const TWO_FACTOR_FOR = ["none", "vault", "everyone"] as const;
export type TwoFactorFor = (typeof TWO_FACTOR_FOR)[number];

export const coreSettingsSchema = z.object({
  /** Empty means: send to every active Owner. */
  alertEmails: z.array(z.email()).default([]),
  telegramChatId: telegramChat,
  /** Which email provider goes first. Empty: what EMAIL_PROVIDER says. */
  emailProvider: z.enum(["", ...EMAIL_PROVIDERS]).default(""),
  /** Between these times only critical news leaves the app. Empty: never quiet. */
  quietFrom: time,
  quietTo: time,
  twoFactorFor: z.enum(TWO_FACTOR_FOR).default("none"),
});
export type CoreSettings = z.infer<typeof coreSettingsSchema>;

export const coreManifest: ModuleManifest<CoreSettings> = {
  key: "core",
  name: "Core",
  permissions: [
    { key: "core.users.manage", label: "Manage users and invitations", siteScoped: false },
    { key: "core.roles.manage", label: "Manage roles and permissions", siteScoped: false },
    { key: "core.clients.read", label: "View clients", siteScoped: true },
    { key: "core.clients.manage", label: "Add and edit clients", siteScoped: false },
    { key: "core.sites.read", label: "View sites", siteScoped: true },
    { key: "core.sites.write", label: "Add and edit sites", siteScoped: true },
    { key: "core.sites.archive", label: "Archive and restore sites", siteScoped: true },
    // Until release 0032 this one was for archiving, so roles can still hold it. `ownerOnly` makes that worth nothing.
    { key: "core.sites.delete", label: "Delete archived sites permanently", siteScoped: true, ownerOnly: true },
    { key: "core.sites.internal", label: "View internal notes, links and team", siteScoped: true },
    { key: "core.activity.read", label: "View activity log", siteScoped: false },
    { key: "core.settings.manage", label: "Manage settings", siteScoped: false },
    { key: "settings.email", label: "Change how emails and Telegram messages are sent", siteScoped: false },
    { key: "teams.manage", label: "Manage teams", siteScoped: false },
    { key: "core.jobs.read", label: "View jobs", siteScoped: false },
    { key: "core.jobs.run", label: "Run jobs now", siteScoped: true },
    { key: "core.jobs.manage", label: "Pause and resume jobs", siteScoped: false },
  ],
  defaultGrants: {
    admin: [
      "core.users.manage", "core.roles.manage", "core.clients.read", "core.clients.manage",
      "core.sites.read", "core.sites.write", "core.sites.archive", "core.sites.internal",
      "core.activity.read", "core.settings.manage", "settings.email", "teams.manage", "core.jobs.read", "core.jobs.run", "core.jobs.manage",
    ],
    developer: [
      "core.clients.read", "core.sites.read", "core.sites.write", "core.sites.internal",
      "core.jobs.read", "core.jobs.run",
    ],
    designer: ["core.clients.read", "core.sites.read", "core.sites.internal"],
    client: ["core.sites.read"],
  },
  nav: [
    { label: "Sites", href: "/sites", icon: "globe", permission: "core.sites.read", order: 10 },
    { label: "Clients", href: "/clients", icon: "building", permission: "core.clients.read", order: 30 },
    { label: "Users", href: "/admin/users", icon: "users", permission: "core.users.manage", order: 10, section: "admin", keywords: "people team invite members" },
    { label: "Roles", href: "/admin/roles", icon: "shield", permission: "core.roles.manage", order: 20, section: "admin", keywords: "permissions access" },
    { label: "Jobs", href: "/admin/jobs", icon: "clock", permission: "core.jobs.read", order: 30, section: "admin", keywords: "schedule worker cron" },
    { label: "Activity", href: "/admin/activity", icon: "list", permission: "core.activity.read", order: 40, section: "admin", keywords: "log history audit" },
    { label: "Settings", href: "/admin/settings", icon: "settings", permission: "core.settings.manage", order: 50, section: "admin", keywords: "timezone alerts modules" },
    { label: "Teams", href: "/admin/settings/teams", icon: "users", permission: "teams.manage", order: 55, searchOnly: true, keywords: "groups departments design developers" },
    { label: "Email settings", href: "/admin/settings/email", icon: "settings", permission: "settings.email", order: 55, searchOnly: true, keywords: "smtp resend sender password test" },
    { label: "Telegram settings", href: "/admin/settings/telegram", icon: "settings", permission: "settings.email", order: 55, searchOnly: true, keywords: "bot token group chat test" },
    { label: "Notification rules", href: "/admin/settings/notifications", icon: "settings", permission: "core.settings.manage", order: 56, searchOnly: true, keywords: "who hears about what alerts quiet hours escalation" },
    { label: "Add site", href: "/sites/new", icon: "plus", permission: "core.sites.write", order: 60, searchOnly: true, everywhere: true, keywords: "new" },
    { label: "Import sites", href: "/sites/import", icon: "plus", permission: "core.sites.write", order: 61, searchOnly: true, everywhere: true, keywords: "csv json" },
    { label: "Add client", href: "/clients/new", icon: "plus", permission: "core.clients.manage", order: 62, searchOnly: true, keywords: "new" },
    { label: "Add role", href: "/admin/roles/new", icon: "plus", permission: "core.roles.manage", order: 63, searchOnly: true, keywords: "new permissions" },
  ],
  siteTabs: [],
  kinds: {
    "core.job": { category: "system", label: "A job doesn't run" },
    "core.worker": { category: "system", label: "The worker was off" },
    "core.delivery": { category: "system", label: "Emails, Telegram or push messages fail" },
  },
  events: {
    "job.stale": {
      kind: "core.job", path: () => "/admin/jobs",
      severity: "critical",
      readPermission: "core.jobs.read",
      render: (e, { link, date }) => ({
        title: `🔴 Job "${e.payload.label}" is not running`,
        lines: [
          e.payload.lastSuccessAt
            ? `Last successful run: ${date(new Date(String(e.payload.lastSuccessAt)))}`
            : "It has never finished successfully.",
          `Expected at least every ${e.payload.staleAfterMinutes} minutes.`,
        ],
        actions: [{ label: "Open jobs", href: link("/admin/jobs") }],
      }),
    },
    "job.recovered": {
      kind: "core.job", weight: "critical", path: () => "/admin/jobs",
      severity: "info",
      readPermission: "core.jobs.read",
      render: (e, { link }) => ({
        title: `🟢 Job "${e.payload.label}" is running again`,
        lines: [],
        actions: [{ label: "Open jobs", href: link("/admin/jobs") }],
      }),
    },
    "worker.was_off": {
      kind: "core.worker", path: () => "/admin/jobs",
      severity: "warning",
      readPermission: "core.jobs.read",
      render: (e, { link, date }) => ({
        title: "🟡 The worker was off",
        lines: [`Nothing was checked from ${date(new Date(String(e.payload.from)))} to ${date(new Date(String(e.payload.until)))}.`],
        actions: [{ label: "Open jobs", href: link("/admin/jobs") }],
      }),
    },
    "delivery.failing": {
      kind: "core.delivery", path: () => "/admin/settings#log",
      severity: "warning",
      readPermission: "core.settings.manage",
      render: (e, { link }) => ({
        title: `🟡 ${e.payload.channel === "email" ? "An email" : e.payload.channel === "push" ? "A push notification" : "A Telegram message"} could not be sent`,
        lines: [`To: ${e.payload.recipient}`, String(e.payload.error ?? "")].filter(Boolean),
        actions: [{ label: "Open settings", href: link("/admin/settings") }],
      }),
    },
    /** What the quiet hours kept back, for one address. */
    "news.summary": {
      severity: "info",
      readPermission: "core.sites.read",
      path: () => "/notifications",
      push: () => ({ body: "Open the app to see them." }),
      mail: () => ({ tag: "Summary" }),
      render: (e, { link, date }) => {
        const items = (e.payload.items ?? []) as { title: string; at: string }[];
        return {
          title: `🌙 ${items.length} updates from the quiet hours`,
          lines: items.map((i) => `${date(new Date(i.at))} · ${i.title}`),
          actions: [{ label: "Open notifications", href: link("/notifications") }],
        };
      },
    },
    /** Made-up news that someone sends from the settings, to see who gets it. */
    "news.sample": {
      severity: (p) => (p.severity === "critical" || p.severity === "warning" ? p.severity : "info"),
      readPermission: "core.sites.read", kind: (p) => String(p.kind), path: () => "/notifications", history: false,
      push: ({ payload: p }) => ({ title: String(p.title).replace(/^\p{Extended_Pictographic}\uFE0F?\s*/u, ""), body: "Nothing is wrong." }),
      mail: ({ payload: p }) => ({ tag: String(p.tag), about: String(p.about), lines: [String((p.lines as string[])[0])], facts: (p.facts ?? []) as [string, string][] }),
      render: ({ payload: p }, { link }) => ({ title: String(p.title), lines: p.lines as string[], actions: [{ label: "Open notifications", href: link("/notifications") }] }),
    },
    "alert.test": {
      mail: () => ({ tag: "Test" }),
      severity: "info",
      readPermission: "core.settings.manage",
      render: (e, { link, date }) => ({
        title: "✅ Test alert",
        lines: [...(e.payload.team ? [`For the team ${e.payload.team}`] : []), `Sent by ${e.payload.by}`, `At: ${date(e.createdAt)}`],
        actions: [{ label: "Open settings", href: link("/admin/settings") }],
      }),
    },
  },
  jobs: [
    { key: "core.watchdog", label: "Watchdog", cron: "*/5 * * * *", timeoutSeconds: 60, retries: 0 },
    {
      key: "site.onboard", label: "Data of a new site", when: "When a site is added or goes live, and when someone refreshes it",
      concurrency: 3, timeoutSeconds: 780, retries: 2,
    },
    { key: "core.cleanup", label: "Cleanup", cron: "30 3 * * *", timeoutSeconds: 300, retries: 2 },
  ],
  settings: { schema: coreSettingsSchema, defaults: { alertEmails: [], telegramChatId: "", emailProvider: "", quietFrom: "", quietTo: "", twoFactorFor: "none" } },
};
