import type { SiteStatus } from "@/modules/monitoring/service";
import { Badge, type Tone } from "@/ui/kit";

export const STATUS_LABELS: Record<SiteStatus, string> = {
  down: "Down", warning: "Warning", blocked: "Blocked", unknown: "Not checked yet", up: "Up", paused: "Paused",
};
const looks: Record<SiteStatus, [string, Tone]> = {
  down: ["🔴", "bad"], warning: ["🟡", "warn"], blocked: ["🟡", "warn"], unknown: ["⚪", "neutral"], up: ["🟢", "good"], paused: ["⚪", "neutral"],
};

export const StatusBadge = ({ status }: { status: SiteStatus }) => (
  <Badge tone={looks[status][1]}><span aria-hidden className="mr-1.5">{looks[status][0]}</span>{STATUS_LABELS[status]}</Badge>
);
