import type { SiteStatus } from "@/modules/monitoring/statuses";
import { StatusBadge as Badge, STATUSES, type Status } from "@/ui/status";

export const LOOK: Record<SiteStatus, Status> = { down: "down", warning: "warning", blocked: "blocked", unknown: "unknown", up: "working", paused: "paused" };

export const STATUS_LABELS = Object.fromEntries(Object.entries(LOOK).map(([k, v]) => [k, STATUSES[v].label])) as Record<SiteStatus, string>;

export const StatusBadge = ({ status }: { status: SiteStatus }) => <Badge status={LOOK[status]} />;
