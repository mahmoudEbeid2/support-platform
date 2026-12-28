import { checkKind } from "./check-kinds";
import type { EventRecord, EventTypeDef, ModuleManifest } from "@/core/modules/types";
import { checkLabel } from "./checks/meta";
import { monitoringDefaults, monitoringSettingsSchema, type MonitoringSettings } from "./config";
import { duration } from "./duration";
import { changePath } from "./paths";
import { placeOf, problemInfo } from "./problem-info";
import { shortTitle } from "./problem-text";
import type { RenewAt } from "./providers/service";
import { eventSeverity, severityOf } from "./severity";

type RenderCtx = Parameters<EventTypeDef["render"]>[1];

const siteName = (e: EventRecord) => e.site?.name ?? "A site";
const time = (v: unknown) => new Date(String(v));
const lasted = (e: EventRecord) => duration(time(e.payload.until).getTime() - time(e.payload.since).getTime());
const openSite = (e: EventRecord, { link }: RenderCtx) =>
  e.site ? [{ label: "Open site", href: link(`/sites/${e.site.id}`) }] : [];
const openDashboard = ({ link }: RenderCtx) => [{ label: "Open dashboard", href: link("/dashboard") }];

/** "Intentional change" is on the page, behind a login: link previews open links by themselves. */
const openChange = (e: EventRecord, ctx: RenderCtx) => [
  ...openSite(e, ctx),
  ...(e.site && e.payload.accept ? [{ label: "Intentional change?", href: ctx.link(changePath(e.site.id, String(e.payload.accept))) }] : []),
];
/** The severity map decides it. */
const icon = (e: EventRecord) => (e.severity === "critical" ? "🔴" : "🟡");
const problem: EventTypeDef["render"] = (e, ctx) => ({
  title: `${icon(e)} ${siteName(e)}: ${checkLabel(e.payload.check)} problem`,
  lines: [
    `Check: ${checkLabel(e.payload.check)} — ${e.payload.cause}`,
    ...((e.payload.lines ?? []) as string[]),
    `Since: ${ctx.date(time(e.payload.since))}`,
  ],
  actions: openChange(e, ctx),
});

const providerChange = (title: string, hint: string): EventTypeDef["render"] => (e, ctx) => ({
  title: `${icon(e)} ${e.payload.about}: ${title}`,
  lines: [`${e.payload.from} → ${e.payload.to}`, hint],
  actions: openSite(e, ctx),
});

const KINDS: Record<string, string> = { domain: "Domain", ssl: "SSL certificate", renewal: "Renewal" };
const SOURCES: Record<string, string> = { rdap: "RDAP", whois: "WHOIS", manual: "entered by hand", certificate: "live certificate" };
const expiryName = (e: EventRecord) => `${KINDS[String(e.payload.kind)]} ${e.payload.name}`;
const expiryLines = (e: EventRecord, ctx: RenderCtx) => [
  ...(e.site && e.site.domain !== e.payload.name ? [`Site: ${e.site.name}`] : []),
  `Expires: ${ctx.date(time(e.payload.expiresAt))} ${time(e.payload.expiresAt).getUTCFullYear()}`,
  `Source: ${SOURCES[String(e.payload.source)] ?? e.payload.source}`,
];
/** Where to renew a domain. Alerts from before this was saved don't have it. */
const renewLines = ({ registrar, reseller, payAt, payUrl, registrarUrl }: Partial<RenewAt>) => [
  ...(registrar ? [`Registrar: ${registrar}${reseller ? `, via ${reseller} (reseller)` : ""}`] : []),
  ...(payAt ? [`We pay at: ${payAt}`] : []),
  ...(payUrl || registrarUrl ? [`Renew here: ${payUrl ?? registrarUrl}`] : []),
];
const openRenewals = (e: EventRecord, ctx: RenderCtx) => [...openSite(e, ctx), { label: "Upcoming renewals", href: ctx.link("/renewals") }];
const expiry: EventTypeDef["render"] = (e, ctx) => {
  const days = Number(e.payload.daysLeft);
  const when = days > 0 ? `expires in ${days} day${days === 1 ? "" : "s"}` : days === 0 ? "expired today" : `expired ${-days} day${days === -1 ? "" : "s"} ago`;
  const at = (e.payload.renewAt ?? {}) as Partial<RenewAt>;
  const link = at.payUrl ?? at.registrarUrl;
  return {
    title: `${icon(e)} ${expiryName(e)} ${when}`,
    lines: [...expiryLines(e, ctx), ...renewLines(at)],
    actions: [...(link ? [{ label: "Renew the domain", href: link }] : []), ...openRenewals(e, ctx)],
  };
};

const siteAbout = (e: EventRecord) => (!e.site ? undefined : e.site.name === e.site.domain ? e.site.domain : `${e.site.name} · ${e.site.domain}`);
const TAGS: Record<string, string> = {
  site_down: "Down", site_up: "Back online", site_blocked: "Blocks our checks", site_unblocked: "Answers again", registrar_changed: "Registrar changed", email_provider_changed: "Email provider changed", hosting_changed: "Hosting changed", dns_reached: "DNS change reached everywhere",
  expiry_renewed: "Renewed", monitor_network_issue: "Our network is down", monitor_network_recovered: "Our network is back",
};
/** The subject, in all the emails of the monitor. */
const mail: NonNullable<EventTypeDef["mail"]> = (e) => {
  const { payload: p } = e;
  const type = e.type.replace("monitoring.", "");
  const what = `${p.name}${p.kind === "domain" ? " domain" : p.kind === "ssl" ? " SSL certificate" : e.site ? ` · ${e.site.name}` : ""}`;
  switch (type) {
    case "check_failing":
    case "check_critical": return { tag: shortTitle(String(p.check)), about: siteAbout(e) };
    case "check_recovered": return { tag: `Solved: ${shortTitle(String(p.check))}`, about: siteAbout(e) };
    case "reminder": return { tag: p.status === "down" ? "Still down" : "Still open", about: siteAbout(e) };
    case "expiry_renewed": return { tag: TAGS[type], about: what };
    case "expiry_soon":
    case "expiry_urgent": {
      const days = Number(p.daysLeft);
      const n = Math.abs(days);
      return { tag: days > 0 ? `Expires in ${n} day${n === 1 ? "" : "s"}` : days === 0 ? "Expired today" : `Expired ${n} day${n === 1 ? "" : "s"} ago`, about: what };
    }
    default: return { tag: TAGS[type], about: siteAbout(e) };
  }
};

const isExpired = (p: Record<string, unknown>) => Number(p.daysLeft) <= 0;
/** A reminder repeats several problems. It counts as the worst one. */
const reminderKind = (p: Record<string, unknown>) => {
  const open = (p.incidents ?? []) as { check: string; severity?: string }[];
  return p.status === "down" ? "monitoring.down" : checkKind((open.find((i) => i.severity === "critical") ?? open[0])?.check);
};
const KIND_OF: Record<string, EventTypeDef["kind"]> = {
  site_down: "monitoring.down", site_blocked: "monitoring.blocked", monitor_network_issue: "monitoring.network",
  check_failing: (p) => checkKind(p.check), check_critical: (p) => checkKind(p.check), reminder: reminderKind,
  expiry_soon: "monitoring.expiring", expiry_urgent: (p) => (isExpired(p) ? "monitoring.expired" : "monitoring.expiring"),
  registrar_changed: "monitoring.provider_changed", email_provider_changed: "monitoring.provider_changed",
};
const path: EventTypeDef["path"] = (e) => placeOf(e).href;

const alert = (type: string) => ({
  severity: (payload: Record<string, unknown>) => eventSeverity({ type, payload }),
  readPermission: "monitoring.read", ackPermission: "monitoring.ack", problem: problemInfo, path, mail,
  kind: KIND_OF[type.replace("monitoring.", "")],
} as const);
/** The end of a problem reaches the people who heard about its start. */
const notice = (kind: EventTypeDef["kind"], weight: EventTypeDef["weight"] = "info") => ({ severity: "info", readPermission: "monitoring.read", path, kind, weight, mail }) as const;

export const monitoringManifest: ModuleManifest<MonitoringSettings> = {
  key: "monitoring",
  name: "Monitoring",
  permissions: [
    { key: "monitoring.read", label: "View monitoring", siteScoped: true },
    { key: "monitoring.settings", label: "Change check settings", siteScoped: true },
    { key: "monitoring.ack", label: "Acknowledge events and set baselines", siteScoped: true },
    { key: "monitoring.renewals.manage", label: "Manage renewals", siteScoped: true },
    { key: "monitoring.reach", label: "Use \"Is it really down?\"", siteScoped: true },
  ],
  defaultGrants: {
    admin: ["monitoring.read", "monitoring.settings", "monitoring.ack", "monitoring.renewals.manage", "monitoring.reach"],
    developer: ["monitoring.read", "monitoring.settings", "monitoring.ack", "monitoring.renewals.manage", "monitoring.reach"],
    designer: ["monitoring.read", "monitoring.reach"],
    client: ["monitoring.read"],
  },
  nav: [
    { label: "Dashboard", href: "/dashboard", icon: "dashboard", permission: "monitoring.read", order: 5, keywords: "monitoring home health uptime problems" },
    { label: "Renewals", href: "/renewals", icon: "calendar", permission: "monitoring.read", order: 20, keywords: "domains ssl certificates expiry" },
    { label: "Add renewal", href: "/renewals/new", icon: "plus", permission: "monitoring.renewals.manage", order: 64, searchOnly: true, keywords: "new" },
  ],
  siteTabs: [
    { key: "uptime", label: "Uptime", permission: "monitoring.read", order: 10 },
    { key: "renewals", label: "Renewals", permission: "monitoring.read", order: 20 },
    { key: "content", label: "Content", permission: "monitoring.read", order: 30 },
    { key: "history", label: "History", permission: "monitoring.read", order: 60 },
    { key: "settings", label: "Settings", permission: "monitoring.settings", order: 70 },
  ],
  kinds: {
    "monitoring.down": { category: "uptime", label: "Site is down" },
    "monitoring.up": { category: "uptime", label: "Site is back" },
    "monitoring.blocked": { category: "uptime", label: "Site blocks our checks" },
    "monitoring.redirect": { category: "uptime", label: "Site sends visitors elsewhere" },
    "monitoring.required_text": { category: "uptime", label: "Required text is missing" },
    "monitoring.slow": { category: "speed", label: "Site is slow" },
    "monitoring.expiring": { category: "renewals", label: "Expires soon" },
    "monitoring.expired": { category: "renewals", label: "Expired" },
    "monitoring.renewed": { category: "renewals", label: "Renewed" },
    "monitoring.dns_changed": { category: "renewals", label: "DNS changed" },
    "monitoring.domain_changed": { category: "renewals", label: "Domain status or lock changed" },
    "monitoring.provider_changed": { category: "renewals", label: "Registrar, hosting or email provider changed" },
    "monitoring.ssl_broken": { category: "renewals", label: "Certificate doesn't work" },
    "monitoring.pages_missing": { category: "content", label: "Pages disappeared" },
    "monitoring.products_dropped": { category: "content", label: "Products dropped" },
    "monitoring.store_api": { category: "content", label: "Store doesn't answer us" },
    "monitoring.noindex": { category: "content", label: "Hidden from Google" },
    "monitoring.contact_mismatch": { category: "content", label: "Contact info mismatch" },
    "monitoring.sitemap_broken": { category: "content", label: "Sitemap is broken" },
    "monitoring.page_shrunk": { category: "content", label: "Homepage got much smaller" },
    "monitoring.network": { category: "system", label: "Our own network has a problem" },
  },
  events: {
    "monitoring.site_down": {
      ...alert("monitoring.site_down"),
      render: (e, ctx) => ({
        title: `${icon(e)} ${siteName(e)} is down`,
        lines: [
          `Check: ${checkLabel(e.payload.check)} — ${e.payload.cause}${Number(e.payload.attempts) > 1 ? ` (${e.payload.attempts} attempts)` : ""}`,
          `Since: ${ctx.date(time(e.payload.since))}`,
        ],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.site_up": {
      ...notice("monitoring.up", "critical"),
      render: (e, ctx) => ({
        title: `🟢 ${siteName(e)} is back after ${lasted(e)}`,
        lines: [`Down from ${ctx.date(time(e.payload.since))} to ${ctx.date(time(e.payload.until))}`],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.check_failing": { ...alert("monitoring.check_failing"), render: problem },
    "monitoring.check_critical": { ...alert("monitoring.check_critical"), render: problem },
    "monitoring.expiry_soon": { ...alert("monitoring.expiry_soon"), render: expiry },
    "monitoring.expiry_urgent": { ...alert("monitoring.expiry_urgent"), render: expiry },
    "monitoring.expiry_renewed": {
      ...notice("monitoring.renewed", "warning"),
      render: (e, ctx) => ({ title: `✅ Renewed: ${expiryName(e)}`, lines: expiryLines(e, ctx), actions: openRenewals(e, ctx) }),
    },
    "monitoring.registrar_changed": {
      ...alert("monitoring.registrar_changed"), closeOnAck: true,
      render: providerChange("the registrar changed", "The domain was possibly transferred. If nobody planned it, contact the old registrar now."),
    },
    "monitoring.email_provider_changed": {
      ...alert("monitoring.email_provider_changed"), closeOnAck: true,
      render: providerChange("the email provider changed", "The client's email is at risk if this wasn't planned."),
    },
    "monitoring.hosting_changed": {
      ...notice("monitoring.provider_changed"),
      render: (e, ctx) => {
        const { from, to, fromProxy, toProxy } = e.payload;
        const [title, hint] = toProxy
          ? [`is behind ${to} now`, "The real host is hidden from now on. You can enter it by hand."]
          : fromProxy
            ? [`is not behind ${from} any more`, "This is the host we see now."]
            : ["moved to a new host", "The addresses of the site belong to another company now."];
        return { title: `ℹ️ ${e.payload.about} ${title}`, lines: [`${from} → ${to}`, hint], actions: openSite(e, ctx) };
      },
    },
    "monitoring.dns_reached": {
      ...notice("monitoring.dns_changed"),
      render: (e, ctx) => ({
        title: `🟢 ${siteName(e)}: DNS change reached everywhere`,
        lines: [`${e.payload.host} points to ${(e.payload.now as string[]).join(", ")} in all ${e.payload.places} places we asked.`, `It took ${lasted(e)}.`],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.check_recovered": {
      ...notice((p) => checkKind(p.check), (p) => severityOf(String(p.check))),
      render: (e, ctx) => ({
        title: `🟢 ${siteName(e)}: ${checkLabel(e.payload.check)} is fine again`,
        lines: [`The problem lasted ${lasted(e)}.`],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.site_blocked": {
      ...alert("monitoring.site_blocked"),
      render: (e, ctx) => ({
        title: `${icon(e)} ${siteName(e)} blocks our checks`,
        lines: [
          String(e.payload.cause),
          `Since: ${ctx.date(time(e.payload.since))}`,
          "Until this is solved, we can't tell if the site is up or down.",
        ],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.site_unblocked": {
      ...notice("monitoring.blocked", "warning"),
      render: (e, ctx) => ({
        title: `🟢 ${siteName(e)} answers our checks again`,
        lines: [`It blocked us for ${lasted(e)}.`],
        actions: openSite(e, ctx),
      }),
    },
    "monitoring.reminder": {
      ...alert("monitoring.reminder"),
      // It repeats problems that have their own events.
      problem: undefined,
      render: (e, ctx) => {
        const open = (e.payload.incidents ?? []) as { check: string; cause: string; since: string }[];
        const status = e.payload.status === "down" ? "is still down" : "still has open problems";
        return {
          title: `${icon(e)} Reminder: ${siteName(e)} ${status}`,
          lines: [
            ...open.map((i) => `${checkLabel(i.check)} — ${i.cause} (since ${ctx.date(time(i.since))})`),
            ...(e.payload.status === "blocked" ? ["The site blocks our requests now, so we can't tell if it is back."] : []),
          ],
          actions: openSite(e, ctx),
        };
      },
    },
    "monitoring.monitor_network_issue": {
      ...alert("monitoring.monitor_network_issue"),
      render: (e, ctx) => ({
        title: `${icon(e)} The monitoring server has a network problem`,
        lines: [
          `${e.payload.failed} of ${e.payload.checked} sites failed, and so did our control URLs.`,
          "The problem is most likely on our side. No site was marked as down because of it, and checks can't be trusted until it is solved.",
          `Since: ${ctx.date(time(e.payload.since))}`,
        ],
        actions: openDashboard(ctx),
      }),
    },
    "monitoring.monitor_network_recovered": {
      ...notice("monitoring.network", "critical"),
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
    {
      key: "monitoring.hourly", label: "Hourly checks", cron: "10 * * * *",
      perSite: true, staleAfterMinutes: 180, timeoutSeconds: 2700, retries: 0,
    },
    {
      // Each site once a day, and every hour while a change of its address is on its way.
      key: "monitoring.dns_spread", label: "DNS in other places", cron: "35 * * * *",
      perSite: true, staleAfterMinutes: 180, timeoutSeconds: 1200, retries: 0,
    },
    {
      key: "monitoring.whois_refresh", label: "Domain lookup", cron: "20 4 * * *",
      perSite: true, staleAfterMinutes: 36 * 60, timeoutSeconds: 3000, retries: 0,
    },
    {
      // Slow on purpose: up to 500 pages of a site, two at a time.
      key: "monitoring.contacts", label: "Contact info check", cron: "15 2 * * *",
      perSite: true, staleAfterMinutes: 36 * 60, timeoutSeconds: 4 * 3600, retries: 0,
    },
    { key: "monitoring.cleanup", label: "Monitoring cleanup", cron: "45 3 * * *", timeoutSeconds: 300, retries: 2 },
  ],
  settings: { schema: monitoringSettingsSchema, defaults: monitoringDefaults },
};
