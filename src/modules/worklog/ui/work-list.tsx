import { ExternalLink, Pencil, Radar } from "lucide-react";
import Link from "next/link";
import { deleteWorkAction } from "@/modules/worklog/actions";
import { REMINDED, WORK_LABELS, WORK_TYPES } from "@/modules/worklog/constants";
import type { getWorkSummary, WorkEntry } from "@/modules/worklog/service";
import { ago, capital, minutesText } from "@/modules/worklog/words";
import { cn } from "@/ui/cn";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { Badge, Button, Numbers, textLink } from "@/ui/kit";
import { Timeline } from "@/ui/timeline";
import { WORK_ICONS, WorkBadge } from "./labels";
import { WorkDialog } from "./work-dialog";

type Summary = Awaited<ReturnType<typeof getWorkSummary>>;
const day = (d: string) => formatDate(d, "UTC", false);

/** When each kind of work was last done. Older than the reminder is a warning. */
export const WorkCards = ({ summary: { last, today } }: { summary: Summary }) => (
  <ul className="grid grid-cols-2 gap-4 lg:grid-cols-4">
    {WORK_TYPES.filter((t) => t !== "other").map((type) => {
      const work = last.find((l) => l.type === type);
      const Icon = WORK_ICONS[type];
      return (
        <li key={type} className={cn("min-w-0 space-y-1 rounded-card border bg-surface-1 p-4", work?.old ? "border-warn-border" : "border-line")}>
          <h3 className="type-label flex items-center gap-1.5 text-muted"><Icon size={14} aria-hidden /> {WORK_LABELS[type]}</h3>
          <p className={cn("type-heading", !work ? "text-hint" : work.old && "text-warn-text")} title={work && day(work.doneAt)}><Numbers>{work ? capital(ago(work.doneAt, today)) : "Never"}</Numbers></p>
          <p dir="auto" className="type-hint line-clamp-2 text-start wrap-anywhere text-muted">{work?.title ?? "Nothing is logged"}</p>
          {work?.old && <p className="type-hint text-warn-text">It is time for an update</p>}
        </li>
      );
    })}
  </ul>
);

/** "3 months ago", in the color of a warning when it is too old. */
export function LastWork({ summary: { last, today }, type }: { summary: Summary; type: (typeof REMINDED)[number] }) {
  const work = last.find((l) => l.type === type);
  return work ? <span title={work.title} className={cn(work.old && "text-warn-text")}><Numbers>{capital(ago(work.doneAt, today))}</Numbers></span> : <span className="text-hint">Never</span>;
}

export const WorkTimeline = ({ entries, today, linkTickets }: { entries: WorkEntry[]; today: string; /** For people who can open tickets. */ linkTickets: boolean }) => (
  <Timeline
    items={entries.map((e) => ({
      id: e.id, tone: "team", title: e.title, time: <Numbers>{day(e.doneAt)}</Numbers>,
      children: (
        <div className="space-y-2">
          {e.description && <p dir="auto" className="text-start whitespace-pre-line">{e.description}</p>}
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <WorkBadge type={e.type} />
            {e.detected ? <Badge icon={Radar}>Seen on the site</Badge> : <span>{e.author}</span>}
            {e.durationMinutes && <span><Numbers>{minutesText(e.durationMinutes)}</Numbers></span>}
            {e.ticketNumber && (linkTickets ? <Link href={`/tickets/${e.ticketNumber}`} className={textLink}>Ticket <span className="num">#{e.ticketNumber}</span></Link> : <span>Ticket <span className="num">#{e.ticketNumber}</span></span>)}
            {e.links.map((l, i) => <a key={i} href={l.url} target="_blank" rel="noreferrer" className={`${textLink} inline-flex max-w-full items-center gap-1 wrap-anywhere`}>{l.label || new URL(l.url).hostname} <ExternalLink size={12} aria-hidden className="shrink-0" /></a>)}
            {e.canEdit && (
              <span className="ms-auto flex">
                <WorkDialog siteId={e.siteId} entry={e} today={today} trigger={<Button variant="ghost" size="icon" aria-label={`Edit "${e.title}"`} title="Edit" className="size-7"><Pencil /></Button>} />
                <ActionButton action={deleteWorkAction.bind(null, e.id)} variant="ghost" title="Delete this entry?" confirm={`"${e.title}" leaves the work log of this site. The activity log keeps who deleted it.`} className="h-7 px-2">Delete</ActionButton>
              </span>
            )}
          </div>
        </div>
      ),
    }))}
  />
);
