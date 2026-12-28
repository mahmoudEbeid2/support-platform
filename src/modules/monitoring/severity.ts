import { daysLeft } from "./duration";

// Pure data: the manifest and the browser use it too.

export type Level = "critical" | "warning";

/**
 * How bad each problem is. The only place that decides it: the alert, the badge
 * of the site, the reason in the table, the problem card and the health score
 * all read it from here.
 */
export const SEVERITY = {
  // The site is down.
  site_down: "critical",
  dns: "critical",
  http: "critical",
  wp_error: "critical",
  // Every 5 minutes.
  redirect: "warning",
  must_contain: "warning",
  slow: "warning",
  page_size: "warning",
  blocked: "warning",
  // Every hour.
  domain_status: "critical",
  domain_lock: "warning",
  domain_ns: "warning",
  dns_a: "warning",
  dns_mx: "warning",
  dns_spread: "warning",
  ssl: "critical",
  sitemap_broken: "warning",
  sitemap_pages: "warning",
  /** So many pages at once that it is not normal editing. */
  sitemap_pages_many: "critical",
  woo: "critical",
  woo_api: "warning",
  noindex: "critical",
  contact: "warning",
  // Dates. Urgent: 7 days or less, or expired.
  expiry_soon: "warning",
  expiry_urgent: "critical",
  expiry_domain: "critical",
  expiry_renewal: "critical",
  // News.
  registrar_changed: "warning",
  email_provider_changed: "warning",
  monitor_network_issue: "critical",
} as const satisfies Record<string, Level>;

export const URGENT_DAYS = 7;
export const expiryKind = (days: number) => (days <= URGENT_DAYS ? "expiry_urgent" : "expiry_soon");

/** Of a check or an incident. `expiry_renewal:<id>` counts as `expiry_renewal`. */
export const severityOf = (kind: string): Level => (SEVERITY as Record<string, Level>)[kind.split(":")[0]!] ?? "warning";
export const worst = (levels: Level[]): Level => (levels.includes("critical") ? "critical" : "warning");
/** Red or amber. */
export const toneOf = (level: Level) => (level === "critical" ? "bad" : "warn");

/** The alert for a problem of this kind. */
export const alertType = (level: Level) => (level === "critical" ? "monitoring.check_critical" : "monitoring.check_failing");

interface ReminderIncident { check: string; severity?: Level }

/** Of an alert. With `now`, an expiry date counts as it is today, not as it was when the alert was sent. */
export function eventSeverity({ type, payload: p }: { type: string; payload: Record<string, unknown> }, now?: Date): Level {
  const name = type.replace("monitoring.", "");
  switch (name) {
    case "check_failing":
    case "check_critical":
      return severityOf(p.check === "sitemap_pages" && name === "check_critical" ? "sitemap_pages_many" : String(p.check));
    case "expiry_soon":
    case "expiry_urgent":
      return severityOf(now ? expiryKind(daysLeft(new Date(String(p.expiresAt)), now)) : name);
    case "reminder":
      if (p.status === "down") return severityOf("site_down");
      return worst(((p.incidents ?? []) as ReminderIncident[]).map((i) => i.severity ?? severityOf(i.check)));
    case "site_blocked":
      return severityOf("blocked");
    default:
      return severityOf(name);
  }
}
