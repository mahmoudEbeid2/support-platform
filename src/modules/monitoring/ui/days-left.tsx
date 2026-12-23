import { Badge } from "@/ui/kit";

/** Expired and the last week in red, the last month in yellow. */
export function DaysLeft({ days }: { days: number | null }) {
  if (days === null) return <span className="text-muted">–</span>;
  const tone = days <= 7 ? "bad" : days <= 30 ? "warn" : "good";
  return <Badge tone={tone}>{days > 0 ? `${days} day${days === 1 ? "" : "s"}` : days === 0 ? "expired today" : `expired ${-days} d ago`}</Badge>;
}
