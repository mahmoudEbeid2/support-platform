import { ArrowUp, CircleCheck, CircleDashed, CircleDot, FileText, Flame, Globe, Hourglass, PenTool, Tag, Wrench, type LucideIcon } from "lucide-react";
import { PRIORITY_LABELS, STATUS_LABELS, TYPE_LABELS, type Priority, type TicketSource, type TicketStatus, type TicketType } from "@/modules/tickets/constants";
import { Badge } from "@/ui/kit";

export const TYPE_ICONS: Record<TicketType, LucideIcon> = { design: PenTool, technical: Wrench, content: FileText, domain: Globe, other: Tag };
export const TypeBadge = ({ type }: { type: TicketType }) => <Badge icon={TYPE_ICONS[type]}>{TYPE_LABELS[type]}</Badge>;

/** Normal is what everything is, so it isn't said. */
export const PriorityBadge = ({ priority }: { priority: Priority }) =>
  priority === "normal" ? null : <Badge tone={priority === "urgent" ? "bad" : "warn"} icon={priority === "urgent" ? Flame : ArrowUp}>{PRIORITY_LABELS[priority]}</Badge>;

const STATUS_ICONS: Record<TicketStatus, LucideIcon> = { new: CircleDashed, in_progress: CircleDot, waiting: Hourglass, done: CircleCheck };
/** "Rahma" of "Rahma Ali", and of an email the part before the @. */
export const firstName = (name: string) => name.split(/[\s@]/)[0]!;

/** `onMe`: the color is for whoever has to do something. */
export const TicketStatusBadge = ({ status, waitingOn, onMe, plain }: { status: TicketStatus; waitingOn: string | null; onMe: boolean; /** Not on whom. */ plain?: boolean }) => (
  <Badge tone={status === "done" ? "ok" : status === "waiting" && onMe ? "warn" : "neutral"} icon={STATUS_ICONS[status]} className="max-w-full">
    <span className="truncate">{status === "waiting" && !plain ? `Waiting on ${onMe ? "you" : waitingOn ? firstName(waitingOn) : "client"}` : STATUS_LABELS[status]}</span>
  </Badge>
);

export const openedBy = (source: TicketSource) => (source === "manual" ? null : `Opened by ${source}`);
