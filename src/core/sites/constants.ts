export const LINK_TYPES = ["design", "technical", "new_design", "content", "other", "custom"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

/** How far the site itself is. Only what is live alerts about uptime, speed and content. */
export const STAGES = ["building", "coming_soon", "live"] as const;
export type Stage = (typeof STAGES)[number];

/** The stage, or that we stopped looking after it for now or for good. */
export type Lifecycle = Stage | "paused" | "archived";
export const LIFECYCLE_LABELS: Record<Lifecycle, string> = { building: "Building", coming_soon: "Coming soon", live: "Live", paused: "Paused", archived: "Archived" };
export const lifecycleOf = (s: { stage: Stage; status: "active" | "paused"; archivedAt?: Date | null }): Lifecycle => (s.archivedAt ? "archived" : s.status === "paused" ? "paused" : s.stage);

export const RESPONSIBILITIES = ["technical", "design", "content", "owner"] as const;
export type Responsibility = (typeof RESPONSIBILITIES)[number];
