import { Archive, Radio } from "lucide-react";
import { lifecycleOf, type Stage } from "@/core/sites/constants";
import { Badge } from "./kit";
import { StatusBadge } from "./status";

/** How far a site is: building, coming soon, live, paused or archived. */
export function LifecycleBadge({ site }: { site: { stage: Stage; status: "active" | "paused"; archivedAt?: Date | null } }) {
  const now = lifecycleOf(site);
  if (now === "live") return <Badge icon={Radio}>Live</Badge>;
  return now === "archived" ? <Badge tone="off" icon={Archive}>Archived</Badge> : <StatusBadge status={now} />;
}
