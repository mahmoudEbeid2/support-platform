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
/** Incident kind of a site that refuses our requests. Not a check of its own. */
export const BLOCKED = "blocked";
export const checkLabel = (k: unknown) => (k === BLOCKED ? "Blocked" : typeof k === "string" && isCheckKey(k) ? CHECKS[k].label : String(k));
