import type { SiteLook } from "@/modules/monitoring/site-status";
import type { SiteStatus } from "@/modules/monitoring/statuses";
import { shortDuration } from "@/ui/format";
import { StatusBadge, STATUSES, type Status } from "@/ui/status";

const LOOK: Record<SiteStatus, Status> = { down: "down", critical: "critical", warning: "warning", blocked: "blocked", unknown: "unknown", up: "working", paused: "paused", building: "building", coming_soon: "coming_soon" };

export const STATUS_LABELS = Object.fromEntries(Object.entries(LOOK).map(([k, v]) => [k, STATUSES[v].label])) as Record<SiteStatus, string>;

/** The one badge for a site, in the table and on its page. */
export const SiteBadge = ({ status, label, onlySlow, downFor }: Pick<SiteLook, "status" | "label" | "onlySlow"> & { downFor: number | null }) => (
  <StatusBadge status={onlySlow ? "slow" : LOOK[status]} label={label ?? undefined} detail={downFor === null ? undefined : shortDuration(downFor)} />
);
