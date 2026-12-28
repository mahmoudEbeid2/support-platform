import { ArrowUpRight, CircleCheck, Ticket } from "lucide-react";
import Link from "next/link";
import { ticketPath, type Priority, type TicketStatus, type TicketType } from "@/modules/tickets/constants";
import { cn } from "@/ui/cn";
import { Avatar } from "@/ui/kit";
import { firstName, PriorityBadge, TicketStatusBadge, TypeBadge } from "./labels";

/** A ticket in the chat, as it is now. The whole card opens it. Without the title for people who don't see tickets. */
export function TicketChatCard({ number, title, status, priority, ticketType, assignee, by, time }: { ticketType: TicketType; number: number; title: string; status: TicketStatus; priority: Priority; assignee: string | null; by: string | null; time: string }) {
  const done = status === "done";
  const body = (
    <>
      <span aria-hidden className={cn("flex size-8 shrink-0 items-center justify-center rounded-control", done ? "bg-ok-bg text-ok-text" : "bg-surface-3 text-brand")}>{done ? <CircleCheck size={16} /> : <Ticket size={16} />}</span>
      <span className="min-w-0 flex-1 space-y-1">
        <span className="type-hint flex flex-wrap items-center gap-x-1.5 text-muted"><span className="num font-medium text-fg-2">#{number}</span> New ticket by {by ? firstName(by) : "the monitor"} <span className="num text-hint">{time}</span></span>
        {title && <span dir="auto" className={cn("type-label line-clamp-2 text-start wrap-anywhere", done && "text-muted")}>{title}</span>}
        <span className="flex flex-wrap items-center gap-2">
          <TicketStatusBadge status={status} waitingOn={null} onMe={false} plain /> <TypeBadge type={ticketType} /> <PriorityBadge priority={priority} />
          <span className="type-hint flex min-w-0 items-center gap-1.5 text-muted">{assignee ? <><Avatar name={assignee} /> <span className="truncate">{assignee}</span></> : "Nobody is assigned"}</span>
        </span>
      </span>
      {title && <span className="type-hint flex shrink-0 items-center gap-0.5 font-medium text-brand"><span className="max-sm:sr-only">Open ticket</span> <ArrowUpRight size={14} aria-hidden /></span>}
    </>
  );
  const look = "flex max-w-xl items-start gap-3 rounded-card border border-line-strong bg-surface-2 p-3";
  return title ? <Link href={ticketPath(number)} prefetch={false} className={cn(look, "hover:border-brand")}>{body}</Link> : <div className={look}>{body}</div>;
}

export const TicketDoneLine = ({ number, by, time }: { number: number; by: string | null; time: string }) => (
  <span className="inline-flex flex-wrap items-center justify-center gap-x-1.5"><CircleCheck size={14} aria-hidden className="text-ok-text" /> <span><Link href={ticketPath(number)} prefetch={false} className="num font-medium text-fg-2 hover:text-brand">#{number}</Link> marked done by <span className="font-medium text-fg-2">{by ?? "the monitor"}</span></span> <span className="num text-hint">{time}</span></span>
);
