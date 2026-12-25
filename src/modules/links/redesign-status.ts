// Pure data: the browser uses it too.
export const PAGE_STATUSES = ["waiting_design", "design_received", "in_progress", "implemented", "reviewed", "live"] as const;
export type PageStatus = (typeof PAGE_STATUSES)[number];
export const PAGE_STATUS_LABELS: Record<PageStatus, string> = { waiting_design: "Waiting for the design", design_received: "Design received", in_progress: "In progress", implemented: "Implemented, to review", reviewed: "Reviewed", live: "Live" };
/** What someone does to get to the next status. */
export const NEXT_STEP: Partial<Record<PageStatus, { to: PageStatus; label: string }>> = {
  design_received: { to: "in_progress", label: "Start" },
  in_progress: { to: "implemented", label: "Implemented" },
  implemented: { to: "reviewed", label: "Reviewed" },
  reviewed: { to: "live", label: "Live" },
};
export const MAX_PAGES = 60;
