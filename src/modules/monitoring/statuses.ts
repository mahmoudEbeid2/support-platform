/** The worst first. In its own file, because the browser needs it too. */
export const SITE_STATUSES = ["down", "warning", "blocked", "unknown", "up", "paused"] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];
