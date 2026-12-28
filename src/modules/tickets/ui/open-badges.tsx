import { AlarmClock } from "lucide-react";
import Link from "next/link";
import { TYPE_LABELS, type TicketType } from "@/modules/tickets/constants";
import type { OpenOfType, OpenTickets } from "@/modules/tickets/open";
import { cn } from "@/ui/cn";
import { Tooltip } from "@/ui/tooltip";
import { TYPE_ICONS } from "./labels";

/** The color says what kind of work it is. Red is only for urgent. */
const LOOK: Record<TicketType, string> = {
  design: "border-cat-speed-border bg-cat-speed-bg text-cat-speed-text",
  technical: "border-cat-uptime-border bg-cat-uptime-bg text-cat-uptime-text",
  content: "border-cat-content-border bg-cat-content-bg text-cat-content-text",
  domain: "border-cat-renewals-border bg-cat-renewals-bg text-cat-renewals-text",
  other: "border-line-strong bg-surface-2 text-fg-2",
};

export const siteTicketsPath = (siteId: string, type?: TicketType) => `/sites/${siteId}/tickets${type ? `?type=${type}` : ""}`;
const words = (t: Pick<OpenOfType, "type" | "count" | "urgent" | "overdue">) =>
  `${t.count} open ${TYPE_LABELS[t.type].toLowerCase()} ticket${t.count === 1 ? "" : "s"}${t.urgent ? `, ${t.urgent} urgent` : ""}${t.overdue ? `, ${t.overdue} overdue` : ""}`;

export function TypePill({ of: t, short, className }: { of: Pick<OpenOfType, "type" | "count" | "urgent" | "overdue">; /** Only the icon and the number. */ short?: boolean; className?: string }) {
  const Icon = TYPE_ICONS[t.type];
  return (
    <span className={cn("type-hint inline-flex h-6 items-center gap-1 rounded-full border px-2 font-medium whitespace-nowrap", t.urgent ? "border-bad-border bg-bad-bg text-bad-text" : LOOK[t.type], short && "h-5 px-1.5", className)}>
      {t.urgent > 0 && <span aria-hidden className="size-1.5 rounded-full bg-bad" />}
      <Icon size={12} aria-hidden />
      {!short && <span>{TYPE_LABELS[t.type]}</span>}
      <span className="num">{t.count}</span>
      {t.overdue > 0 && <span className="inline-flex items-center gap-0.5 text-warn-text"><AlarmClock size={12} aria-hidden />{!short && "overdue"}</span>}
    </span>
  );
}

/** One pill for each type that has open tickets. Each opens the tickets of the site with only that type. */
export function OpenBadges({ siteId, open, short }: { siteId: string; open: OpenTickets | undefined; short?: boolean }) {
  if (!open?.total) return null;
  return (
    // Above the link that covers a row.
    <span className="relative z-10 inline-flex flex-wrap gap-1.5">
      {open.types.map((t) => (
        <Tooltip key={t.type} content={<ul className="space-y-0.5">{t.named.map((n) => <li key={n.number} dir="auto"><span className="num text-hint">#{n.number}</span> {n.title}</li>)}{t.count > t.named.length && <li className="text-hint">and {t.count - t.named.length} more</li>}</ul>}>
          <Link href={siteTicketsPath(siteId, t.type)} prefetch={false} aria-label={words(t)} className="rounded-full"><TypePill of={t} short={short} /></Link>
        </Tooltip>
      ))}
    </span>
  );
}

/** Inside something that is a link already. */
export const OpenMarks = ({ open }: { open: OpenTickets | undefined }) =>
  open?.total ? <span className="inline-flex shrink-0 gap-1"><span className="sr-only">{open.types.map(words).join(", ")}</span><span aria-hidden className="inline-flex gap-1">{open.types.map((t) => <TypePill key={t.type} of={t} short />)}</span></span> : null;
