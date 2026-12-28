export const LINK_TYPES = ["design", "technical", "new_design", "content", "other", "custom"] as const;
export type LinkType = (typeof LINK_TYPES)[number];

/** How far the site itself is. Only what is live alerts about uptime, speed and content. */
export const STAGES = ["building", "coming_soon", "live"] as const;
export type Stage = (typeof STAGES)[number];

/** The stage, or that we stopped looking after it for now or for good. */
export type Lifecycle = Stage | "paused" | "archived";
export const LIFECYCLE_LABELS: Record<Lifecycle, string> = { building: "Building", coming_soon: "Coming soon", live: "Live", paused: "Paused", archived: "Archived" };
export const lifecycleOf = (s: { stage: Stage; status: "active" | "paused"; archivedAt?: Date | null }): Lifecycle => (s.archivedAt ? "archived" : s.status === "paused" ? "paused" : s.stage);

export const RESPONSIBILITIES = ["technical", "renewals", "design", "content", "owner"] as const;
export type Responsibility = (typeof RESPONSIBILITIES)[number];
export const RESPONSIBILITY_LABELS: Record<Responsibility, { label: string; hint: string }> = {
  technical: { label: "Technical", hint: "Down, slow, content and technical tickets" },
  renewals: { label: "Renewals", hint: "Domains, certificates, hosting and DNS" },
  design: { label: "Design", hint: "Reviews, designs and design tickets" },
  content: { label: "Content", hint: "Content tickets" },
  owner: { label: "Owner of the site", hint: "Tickets nobody else is responsible for" },
};

/** What someone looks after. The release before this one only knew one thing for each person, and still writes it there. */
export const responsibilitiesOf = (a: { responsibility: Responsibility | null; responsibilities: Responsibility[] }): Responsibility[] =>
  RESPONSIBILITIES.filter((r) => a.responsibilities.includes(r) || a.responsibility === r);

export const DELETION_STATUSES = ["stopping", "backup", "ready", "done", "failed"] as const;
export type DeletionStatus = (typeof DELETION_STATUSES)[number];
