import { CalendarClock, CalendarX, CircleCheck, CircleDashed, CirclePause, CircleX, Gauge, Hammer, Hourglass, OctagonAlert, ShieldAlert, TriangleAlert, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { Badge, Numbers, tones, type Tone } from "./kit";

/** Always an icon, a word and a color: never the color alone. */
export const STATUSES = {
  working: { label: "Working", icon: CircleCheck, tone: "ok" },
  slow: { label: "Slow", icon: Gauge, tone: "warn" },
  warning: { label: "Warning", icon: TriangleAlert, tone: "warn" },
  blocked: { label: "Blocked", icon: ShieldAlert, tone: "warn" },
  critical: { label: "Critical", icon: OctagonAlert, tone: "bad" },
  down: { label: "Down", icon: CircleX, tone: "bad" },
  expired: { label: "Expired", icon: CalendarX, tone: "bad" },
  paused: { label: "Paused", icon: CirclePause, tone: "off" },
  building: { label: "Building", icon: Hammer, tone: "off" },
  coming_soon: { label: "Coming soon", icon: Hourglass, tone: "off" },
  unknown: { label: "Not checked yet", icon: CircleDashed, tone: "off" },
} as const satisfies Record<string, { label: string; icon: LucideIcon; tone: Tone }>;
export type Status = keyof typeof STATUSES;

/** `detail` follows the word: "Down 12 min". `label` says it better than the status: "Hidden from Google". */
export function StatusBadge({ status, label, detail }: { status: Status; label?: string; detail?: string }) {
  const { label: word, icon: Icon, tone } = STATUSES[status];
  return (
    <Badge tone={tone} className="max-w-full">
      <span className="relative flex size-3 shrink-0 items-center justify-center">
        {status === "down" && <span aria-hidden className="pulse-dot absolute size-2 rounded-full bg-bad" />}
        <Icon size={12} aria-hidden className="relative" />
      </span>
      <span className="truncate">{label ?? word}</span>
      {detail && <Numbers>{detail}</Numbers>}
    </Badge>
  );
}

const plural = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** Expired or at most 7 days: bad. At most 30: warn. With `name` it is short: "Domain 5 d". */
export function DaysLeft({ days, name }: { days: number | null; name?: string }) {
  if (days === null) return <span className="text-muted">–</span>;
  const [tone, icon]: [Tone, LucideIcon] = days <= 0 ? ["bad", CalendarX] : days <= 7 ? ["bad", CalendarClock] : days <= 30 ? ["warn", CalendarClock] : ["ok", CircleCheck];
  return (
    <Badge tone={tone} icon={icon}>
      {name
        ? <><span className="max-w-32 truncate">{name}</span><span><Numbers>{days > 0 ? `${days} d` : days === 0 ? "expired today" : `expired ${-days} d ago`}</Numbers></span></>
        : <span><Numbers>{days > 0 ? plural(days) : days === 0 ? "Expired today" : `Expired ${plural(-days)} ago`}</Numbers></span>}
    </Badge>
  );
}

/** Something that needs a person. Say what happened and what was done, in one plain sentence. */
export const ProblemCard = ({ tone, title, site, action, footer, children }: {
  tone: "bad" | "warn"; title: string; site?: ReactNode; action?: ReactNode; children: ReactNode;
  /** Under the text: who is on it, and the buttons. */
  footer?: ReactNode;
}) => {
  const Icon = tone === "bad" ? CircleX : TriangleAlert;
  return (
    <article className={cn("flex items-start gap-3 rounded-card border p-4", tones[tone])}>
      <Icon size={16} aria-hidden className="mt-0.5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        <h3 className="type-label"><Numbers>{title}</Numbers></h3>
        {site && <p className="type-label break-words text-fg">{site}</p>}
        <div className="break-words text-fg-2">{children}</div>
        {footer && <div className="flex flex-wrap items-center gap-2 pt-2">{footer}</div>}
      </div>
      {action}
    </article>
  );
};
