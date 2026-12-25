// Pure data: the browser uses it too.
export const LINK_KINDS = ["design", "brand", "files", "staging", "other"] as const;
export type LinkKind = (typeof LINK_KINDS)[number];
export const LINK_KIND_LABELS: Record<LinkKind, string> = { design: "Design", brand: "Brand", files: "Files", staging: "Staging", other: "Other" };

export const LINK_STATUSES = ["current", "in_review", "archived"] as const;
export type LinkStatus = (typeof LINK_STATUSES)[number];
export const LINK_STATUS_LABELS: Record<LinkStatus, string> = { current: "Current", in_review: "In review", archived: "Archived" };

/** `private`: it asks for a login, so we can't tell. */
export const HEALTH_STATES = ["unknown", "ok", "private", "broken"] as const;
export type HealthState = (typeof HEALTH_STATES)[number];

export const FILE_ROLES = ["thumb", "before", "after"] as const;
export type FileRole = (typeof FILE_ROLES)[number];

export const MAX_NOTE = 2000;
/** The site's tab. Without a site: the page with all links. */
export const linkPath = (siteId: string | null, linkId?: string) => `${siteId ? `/sites/${siteId}/links` : "/links"}${linkId ? `?open=${linkId}` : ""}`;
