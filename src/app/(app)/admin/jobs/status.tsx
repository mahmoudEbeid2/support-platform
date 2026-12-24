import { CircleCheck, CircleX, Loader, TriangleAlert, type LucideIcon } from "lucide-react";
import type { JobError } from "@/core/jobs/schema";
import { Badge, type Tone } from "@/ui/kit";

const LOOK: Record<string, { label: string; tone: Tone; icon: LucideIcon }> = {
  success: { label: "Succeeded", tone: "ok", icon: CircleCheck },
  partial: { label: "Some errors", tone: "warn", icon: TriangleAlert },
  failed: { label: "Failed", tone: "bad", icon: CircleX },
  running: { label: "Running", tone: "neutral", icon: Loader },
};

export const RunStatus = ({ status }: { status: string }) => {
  const { label, tone, icon } = LOOK[status]!;
  return <Badge tone={tone} icon={icon}>{label}</Badge>;
};

/** "2 errors", which opens to show them. */
export const RunErrors = ({ errors, first = "" }: { errors: JobError[]; first?: string }) => (
  <details className="text-muted">
    <summary className="type-label w-fit rounded-control text-fg-2">{first}<span className="num">{errors.length}</span> error{errors.length === 1 ? "" : "s"}</summary>
    <ul className="mt-2 max-h-60 space-y-1 overflow-y-auto wrap-anywhere">{errors.map((e, i) => <li key={i}>{e.message}</li>)}</ul>
  </details>
);
