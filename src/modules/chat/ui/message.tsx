"use client";

import { Ellipsis, Link as LinkIcon, Pencil, Reply, SmilePlus, Ticket, Trash2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { deleteAction, editAction, reactAction } from "@/modules/chat/actions";
import { MAX_MESSAGE, messagePath, GENERAL, REACTIONS } from "@/modules/chat/constants";
import type { MessageView } from "@/modules/chat/service";
import { cn } from "@/ui/cn";
import { ConfirmDialog } from "@/ui/dialog";
import { Attachments } from "@/ui/files";
import { Avatar, Button } from "@/ui/kit";
import { Markdown } from "@/ui/markdown";
import { DropdownMenu, Popover } from "@/ui/menu";
import { MessageField } from "@/ui/message-field";
import { toast } from "@/ui/toast";
import { Tooltip } from "@/ui/tooltip";

const time = (at: string, timeZone: string) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit" }).format(new Date(at));

export function Message({ message: m, first, marked, tz, people, mayWrite, touch, cards, note, onReply, onTicket, onJump }: {
  message: MessageView;
  /** Shows who wrote it. The next ones of the same person don't. */
  first: boolean;
  /** Someone was sent to this one. */
  marked: boolean;
  tz: string;
  people: { id: string; name: string }[];
  mayWrite: boolean;
  /** No mouse: everything is in the menu. */
  touch: boolean;
  /** What the text is about, under it. */
  cards?: (m: MessageView) => ReactNode;
  /** What the app wrote, as a card. */
  note?: (data: NonNullable<MessageView["data"]>, time: string) => ReactNode;
  onReply: () => void;
  onTicket: (() => void) | null;
  onJump: (seq: number) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const names = people.map((p) => p.name);
  const tell = (result: { error?: string }) => void (result.error && toast.error(result.error));
  const react = async (emoji: string) => tell(await reactAction(m.id, emoji));
  if (m.kind === "note" && m.data && note) {
    const line = m.data.type === "ticket_done";
    return (
      <li id={`m${m.seq}`} className={cn("px-4 py-2", line ? "type-hint text-center text-muted" : "sm:ps-14", marked && "bg-surface-2 ring-1 ring-brand ring-inset")}>
        {m.replyTo && !line && <button type="button" onClick={() => onJump(m.replyTo!.seq)} className="type-hint mb-1 flex max-w-full items-center gap-1.5 text-muted hover:text-fg"><Reply size={12} aria-hidden className="shrink-0" /> <span className="truncate">From a message of {m.replyTo.name}</span></button>}
        {note(m.data, time(m.at, tz))}
      </li>
    );
  }
  if (m.kind === "note") {
    return (
      <li id={`m${m.seq}`} className={cn("type-hint flex flex-wrap items-center justify-center gap-x-1.5 px-4 py-2 text-center text-hint [&_p]:text-muted", marked && "bg-surface-2")}>
        <Ticket size={12} aria-hidden /> <span className="font-medium text-muted">{m.author.name}</span> <Markdown text={m.body} names={[]} /> <span className="num">{time(m.at, tz)}</span>
      </li>
    );
  }
  const copyLink = async () => {
    await navigator.clipboard.writeText(`${location.origin}${messagePath(m.channel === GENERAL ? null : m.channel, m.seq)}`).then(() => toast.success("Link copied."), () => toast.error("The link could not be copied."));
  };
  return (
    <li id={`m${m.seq}`} className={cn("group relative flex gap-3 px-4 py-0.5 hover:bg-surface-2 focus-within:bg-surface-2", first && "mt-3", marked && "bg-surface-2 ring-1 ring-brand ring-inset")}>
      <div className="w-7 shrink-0 pt-0.5">
        {first ? <Avatar name={m.author.name} /> : <span className="num type-hint invisible block pt-0.5 text-center text-hint group-hover:visible pointer-coarse:hidden">{time(m.at, tz)}</span>}
      </div>
      <div className="min-w-0 flex-1 space-y-1">
        {first && <p className="flex flex-wrap items-baseline gap-x-2"><span className="type-label wrap-anywhere">{m.author.name}</span> <time dateTime={m.at} className="num type-hint text-hint">{time(m.at, tz)}</time></p>}
        {m.replyTo && (
          <button type="button" onClick={() => onJump(m.replyTo!.seq)} className="type-hint flex max-w-full items-center gap-1.5 rounded-control border-s-2 border-line-strong ps-2 text-start text-muted hover:text-fg">
            <span className="shrink-0 font-medium">{m.replyTo.name}</span> <span dir="auto" className="truncate">{m.replyTo.text === null ? "Message deleted" : m.replyTo.text || "A file"}</span>
          </button>
        )}
        {m.deleted ? <p className="text-hint italic">Message deleted</p> : editing ? <Edit message={m} people={people} onDone={() => setEditing(false)} /> : (
          <>
            {m.body && <div className="flex flex-wrap items-end gap-x-2"><div className="max-w-full min-w-0"><Markdown text={m.body} names={names} /></div>{m.edited && <span className="type-hint text-hint">edited</span>}</div>}
            {cards?.(m)}
            <Attachments files={m.files} area="chat" />
          </>
        )}
        {m.reactions.length > 0 && (
          <ul aria-label="Reactions" className="flex flex-wrap gap-1 pt-0.5">
            {m.reactions.map((r) => (
              <li key={r.emoji}>
                <Tooltip content={r.names.join(", ")}>
                  <button type="button" disabled={!mayWrite} aria-pressed={r.mine} aria-label={`${r.emoji}, ${r.names.join(", ")}`} onClick={() => void react(r.emoji)} className={cn("type-hint flex h-6 items-center gap-1 rounded-full border border-line-strong bg-surface-2 px-2 text-muted hover:border-brand", r.mine && "border-brand text-fg")}>
                    <span aria-hidden>{r.emoji}</span> <span className="num">{r.names.length}</span>
                  </button>
                </Tooltip>
              </li>
            ))}
          </ul>
        )}
      </div>
      {!m.deleted && !editing && (
        <div className="absolute end-3 -top-3 z-10 flex rounded-control border border-line-strong bg-surface-2 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 has-data-[state=open]:opacity-100 pointer-coarse:top-0 pointer-coarse:border-transparent pointer-coarse:bg-transparent pointer-coarse:opacity-100">
          {mayWrite && <span className="contents pointer-coarse:hidden"><ReactButton onChoose={react} /><Button variant="ghost" size="icon" className="size-7" aria-label="Reply" title="Reply" onClick={onReply}><Reply /></Button></span>}
          <DropdownMenu
            header={mayWrite && touch && <Emojis onChoose={react} />}
            groups={[
              [...(mayWrite ? [{ label: "Reply", icon: Reply, onSelect: onReply }] : []), ...(onTicket ? [{ label: "Turn into ticket", icon: Ticket, onSelect: onTicket }] : []), { label: "Copy link", icon: LinkIcon, onSelect: () => void copyLink() }],
              m.mine && mayWrite ? [{ label: "Edit", icon: Pencil, onSelect: () => setTimeout(() => setEditing(true)) }, { label: "Delete", icon: Trash2, danger: true, onSelect: () => setTimeout(() => setAsking(true)) }] : [],
            ]}
            trigger={<Button variant="ghost" size="icon" className="size-7" aria-label="More" title="More"><Ellipsis /></Button>}
          />
        </div>
      )}
      <ConfirmDialog open={asking} onOpenChange={setAsking} title="Delete this message?" confirm="Delete" variant="danger" onConfirm={async () => tell(await deleteAction(m.id))}>Its text and files are gone for everyone. The channel shows &quot;Message deleted&quot; in its place.</ConfirmDialog>
    </li>
  );
}

const Emojis = ({ onChoose }: { onChoose: (emoji: string) => void }) => (
  <div role="group" aria-label="React" className="flex flex-wrap gap-0.5">
    {REACTIONS.map((e) => <button key={e} type="button" aria-label={`React with ${e}`} onClick={() => onChoose(e)} className="type-heading flex size-8 items-center justify-center rounded-control hover:bg-surface-3">{e}</button>)}
  </div>
);
function ReactButton({ onChoose }: { onChoose: (emoji: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover label="React" align="end" className="w-auto p-1" open={open} onOpenChange={setOpen} trigger={<Button variant="ghost" size="icon" className="size-7" aria-label="React" title="React"><SmilePlus /></Button>}>
      <Emojis onChoose={(e) => { setOpen(false); onChoose(e); }} />
    </Popover>
  );
}

function Edit({ message: m, people, onDone }: { message: MessageView; people: { id: string; name: string }[]; onDone: () => void }) {
  const [body, setBody] = useState(m.body);
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (saving) return;
    setSaving(true);
    const { error } = await editAction(m.id, body);
    setSaving(false);
    if (error) return void toast.error(error);
    onDone();
  };
  return (
    <div className="space-y-2 py-1">
      <MessageField
        autoFocus aria-label="Change the message" onFocus={(e) => e.currentTarget.setSelectionRange(m.body.length, m.body.length)} value={body} onValue={setBody} people={people} rows={1} maxLength={MAX_MESSAGE}
        onKeyDown={(e) => {
          if (e.key === "Escape") onDone();
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || window.matchMedia("(pointer: coarse)").matches) return;
          e.preventDefault();
          void save();
        }}
      />
      <div className="flex gap-2"><Button variant="secondary" disabled={saving} onClick={() => void save()}>Save</Button><Button variant="ghost" onClick={onDone}>Cancel</Button></div>
    </div>
  );
}
