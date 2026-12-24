/** The worst first. In its own file, because the browser needs it too. */
export const SITE_STATUSES = ["down", "critical", "warning", "blocked", "unknown", "up", "coming_soon", "building", "paused"] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];
/** Not live: its problems are on its own page only, and nobody is told. */
export const isQuiet = (s: SiteStatus) => s === "building" || s === "coming_soon" || s === "paused";
