// Pure data: the manifest and the UI use it too, so no check code here.

export interface CheckMeta {
  label: string;
  /** What it looks at, for the settings form. */
  hint: string;
  /** Its failure means the whole site is down. The others only raise a warning. */
  down: boolean;
  /** Bad runs in a row before it counts as failing. */
  failAfter: number;
}

export const CHECKS = {
  dns: { label: "DNS", hint: "The domain resolves to an address.", down: true, failAfter: 1 },
  http: { label: "HTTP", hint: "The homepage answers in time, without a 4xx or 5xx error.", down: true, failAfter: 1 },
  wp_error: { label: "WordPress error", hint: "No WordPress error page and no visible PHP error.", down: true, failAfter: 1 },
  redirect: { label: "Redirect", hint: "The site doesn't send visitors to another domain.", down: false, failAfter: 1 },
  must_contain: { label: "Required text", hint: "A text that must be on the homepage. Runs only when a text is set.", down: false, failAfter: 1 },
  slow: { label: "Response time", hint: "Warns after 3 slow runs in a row.", down: false, failAfter: 3 },
  page_size: { label: "Page size", hint: "Warns when the homepage suddenly gets much smaller than usual.", down: false, failAfter: 1 },
} as const satisfies Record<string, CheckMeta>;

export type CheckKey = keyof typeof CHECKS;
export const CHECK_KEYS = Object.keys(CHECKS) as CheckKey[];
export const isCheckKey = (k: string): k is CheckKey => Object.hasOwn(CHECKS, k);
/** Open problems of these kinds mean that the site is down. */
export const DOWN_KINDS: readonly string[] = CHECK_KEYS.filter((k) => CHECKS[k].down);
/** Checks of the hourly job. They never mark a site as down. */
export const HOURLY = {
  domain: { label: "Domain", hint: "Expiry date, registry status, transfer lock and nameservers, and the daily search for providers." },
  dns_records: { label: "DNS records", hint: "Warns when the A or MX records change." },
  ssl: { label: "SSL certificate", hint: "The certificate is valid, and not about to expire." },
  sitemap: { label: "Sitemap and pages", hint: "Pages that are not found any more, in the sitemap or after they left it." },
  woo: { label: "WooCommerce products", hint: "Categories that lose products or disappear. Only for WooCommerce sites." },
  contact: { label: "Contact info", hint: "Once a day: every page shows the right phones, emails and address. Only when they are written below." },
  noindex: { label: "Visible to Google", hint: "No noindex, and robots.txt doesn't close the whole site." },
} as const satisfies Record<string, { label: string; hint: string }>;
export type HourlyKey = keyof typeof HOURLY;
export const HOURLY_KEYS = Object.keys(HOURLY) as HourlyKey[];

/** Everything with a row in `site_check_settings`. */
export const SETTINGS_META: Record<CheckKey | HourlyKey, { label: string; hint: string }> = { ...CHECKS, ...HOURLY };
export type SettingKey = keyof typeof SETTINGS_META;
export const SETTING_KEYS = Object.keys(SETTINGS_META) as SettingKey[];

/** Problems the hourly checks report, one open incident of each per site. */
export const KIND_LABELS: Record<string, string> = {
  domain_status: "Domain status",
  domain_lock: "Transfer lock",
  domain_ns: "Nameservers",
  dns_a: "A record",
  dns_mx: "MX record",
  dns_spread: "DNS in other places",
  ssl: "SSL certificate",
  sitemap_broken: "Sitemap",
  sitemap_pages: "Pages",
  woo: "Products",
  woo_api: "Store API",
  noindex: "Google visibility",
  contact: "Contact info",
  expiry_domain: "Domain expired",
  expiry_renewal: "Renewal overdue",
};

/** Incident kind of a site that refuses our requests. Not a check of its own. */
export const BLOCKED = "blocked";
export const checkLabel = (k: unknown) => (k === BLOCKED ? "Blocked" : typeof k !== "string" ? String(k) : isCheckKey(k) ? CHECKS[k].label : (KIND_LABELS[k.split(":")[0]!] ?? k));
