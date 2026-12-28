import { CircleCheck, RotateCcw } from "lucide-react";
import type { ReactNode } from "react";
import { deleteCommentAction, updateTicketAction } from "@/modules/tickets/actions";
import { PRIORITY_LABELS, STATUS_LABELS, type Priority, type TicketStatus, TYPE_LABELS, type TicketType } from "@/modules/tickets/constants";
import type { TicketView as Ticket } from "@/modules/tickets/service";
import { Attachments, type Attached } from "@/ui/files";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Avatar, Badge } from "@/ui/kit";
import { Markdown } from "@/ui/markdown";
import { openedBy, PriorityBadge, TicketStatusBadge, TypeBadge } from "./labels";
import { BackToList } from "./back-to-list";
import { MarkDone } from "./mark-done";
import { ReplyBox } from "./reply-box";
import { SidePanel } from "./side-panel";

type Change = Extract<Ticket["entries"][number], { kind: "change" }>;

/** "Rahma set the status to Waiting on you". */
export function changeSentence({ actor, what, value, waitingOn, onMe }: Pick<Change, "actor" | "what" | "value" | "waitingOn" | "onMe">) {
  const who = actor ?? "The system";
  switch (what) {
    case "status": return value === "done" ? `${who} marked it done` : `${who} set the status to ${value === "waiting" ? `Waiting on ${onMe ? "you" : (waitingOn ?? "the client")}` : STATUS_LABELS[value as TicketStatus]}`;
    case "assignee": return !value ? `${who} took the assignee off` : value === actor ? `${who} took it` : `${who} assigned it to ${value}`;
    case "priority": return `${who} set the priority to ${PRIORITY_LABELS[value as Priority]}`;
    case "type": return `${who} set the type to ${TYPE_LABELS[value as TicketType]}`;
    case "due": return value ? `${who} set the due date to ${formatDate(value, "UTC", false)}` : `${who} took the due date off`;
    case "labels": return value ? `${who} set the labels to ${value}` : `${who} took the labels off`;
    default: return `${who} changed it`;
  }
}

function Message({ author, at, tz, names, body, files, badge, action, deleted }: {
  author: string | null; at: Date; tz: string; names: string[]; body: string; files: Attached[]; badge?: ReactNode; action?: ReactNode;
  /** Instead of the text. */
  deleted?: string;
}) {
  return (
    <article className="flex items-start gap-3">
      <Avatar name={author ?? "System"} />
      <div className="min-w-0 flex-1 rounded-card border border-line bg-surface-1 px-4 py-3">
        <header className="mb-1 flex min-h-7 flex-wrap items-center gap-x-2">
          <span className="type-label min-w-0 wrap-anywhere">{author ?? "System"}</span>
          <span className="type-hint text-hint"><RelativeTime date={at} exact={formatDate(at, tz)} /></span>
          {badge}
          {action && <span className="ms-auto">{action}</span>}
        </header>
        {deleted ? <p className="text-hint">{deleted}</p> : (
          <div className="space-y-3">
            {body && <Markdown text={body} names={names} />}
            <Attachments files={files} area="tickets" />
            {!body && !files.length && <p className="text-hint">No description.</p>}
          </div>
        )}
      </div>
    </article>
  );
}

/** A ticket: its conversation, and everything about it on the side. */
export function TicketDetails({ ticket: t, me, tz, note, extra, tools, askTime }: {
  ticket: Ticket; me: string; tz: string;
  /** About the work log, which is another module. */
  note?: ReactNode;
  extra?: ReactNode;
  /** More buttons at the top. */
  tools?: ReactNode;
  /** After "Mark done": opens the entry in the work log. */
  askTime: boolean;
}) {
  const names = t.people.map((p) => p.name);
  const done = t.status === "done";
  return (
    <div className="@container min-w-0 space-y-4">
      <BackToList />
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1 basis-64 space-y-2">
          <div className="flex flex-wrap items-center gap-2">
            <span className="num type-label text-muted">#{t.number}</span>
            <TypeBadge type={t.type} />
            <TicketStatusBadge status={t.status} waitingOn={t.waitingOn?.name ?? null} onMe={t.waitingOn?.id === me} />
            <PriorityBadge priority={t.priority} />
            {t.labels.map((l) => <Badge key={l}><bdi>{l}</bdi></Badge>)}
          </div>
          <h1 dir="auto" className="type-title text-start wrap-anywhere">{t.title}</h1>
        </div>
        <div className="flex flex-wrap gap-2">
          {tools}
          {t.may.manage && (done
            ? <ActionButton action={updateTicketAction.bind(null, t.number, { status: "in_progress" })} done="Opened again."><RotateCcw /> Reopen</ActionButton>
            : <MarkDone number={t.number} askTime={askTime}><CircleCheck /> Mark done</MarkDone>)}
        </div>
      </header>
      {extra}
      <div className="grid items-start gap-4 @2xl:grid-cols-[minmax(0,1fr)_15rem]">
        <div className="min-w-0 space-y-4">
          <section aria-label="Conversation" className="space-y-4">
            <Message author={t.requester?.name ?? null} at={t.createdAt} tz={tz} names={names} body={t.description} files={t.files} badge={!t.requester && <Badge>{openedBy(t.source) ?? "Automatic"}</Badge>} />
            {t.entries.map((e) =>
              e.kind === "change" ? (
                <p key={e.id} className="type-hint flex flex-wrap items-center gap-x-2 ps-10 text-muted">
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-line-strong" />
                  <span className="min-w-0 wrap-anywhere">{changeSentence(e)}</span>
                  <span className="text-hint"><RelativeTime date={e.at} exact={formatDate(e.at, tz)} /></span>
                </p>
              ) : (
                <Message
                  key={e.id} author={e.author} at={e.at} tz={tz} names={names} body={e.body} files={e.files}
                  badge={e.internal && <Badge>Internal</Badge>}
                  deleted={e.deleted ? `${e.deleted.by ?? "Someone"} deleted this reply.` : undefined}
                  action={t.may.manage && !e.deleted && (
                    <ActionButton action={deleteCommentAction.bind(null, t.number, e.id)} variant="ghost" title="Delete this reply?" confirm="Its text and files are gone for everyone. The conversation shows that you deleted it." className="h-7 px-2">Delete</ActionButton>
                  )}
                />
              ),
            )}
          </section>
          {t.may.reply && <ReplyBox key={t.id} number={t.number} people={t.people.filter((p) => p.id !== me)} sendBackTo={t.sendBackTo?.name ?? null} />}
        </div>
        <SidePanel ticket={t} me={me} note={note} />
      </div>
    </div>
  );
}
