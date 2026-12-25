"use client";

import { ArrowUp, Reply, X } from "lucide-react";
import { useImperativeHandle, useRef, useState, type ReactNode, type Ref } from "react";
import { sendAction } from "@/modules/chat/actions";
import { looksSecret, MAX_MESSAGE } from "@/modules/chat/constants";
import type { MessageView } from "@/modules/chat/service";
import { Dialog } from "@/ui/dialog";
import { AttachButton, fileEvents, UploadList, useUploads } from "@/ui/files";
import { Button } from "@/ui/kit";
import { MessageField } from "@/ui/message-field";
import { toast } from "@/ui/toast";

/** On a phone Enter makes a new line, because there is no Shift. */
const hasKeyboard = () => !window.matchMedia("(pointer: coarse)").matches;
const TYPING_EVERY = 3000;

export interface ComposerHandle { focus: () => void }

/** `save`: a dialog that puts a password where it belongs. Null for people who can't do that. */
export function Composer({ ref, channel, name, people, replyTo, onReplyDone, onSent, save }: {
  ref?: Ref<ComposerHandle>;
  channel: string;
  name: string;
  people: { id: string; name: string }[];
  replyTo: MessageView | null;
  onReplyDone: () => void;
  onSent: (m: MessageView) => void;
  save: ((text: string, close: () => void, saved: () => void) => ReactNode) | null;
}) {
  const [body, setBody] = useState("");
  const [sending, setSending] = useState(false);
  const [warning, setWarning] = useState<"ask" | "save" | null>(null);
  const uploads = useUploads("chat");
  const form = useRef<HTMLFormElement>(null);
  const told = useRef(0);
  const focus = () => form.current?.querySelector("textarea")?.focus();
  useImperativeHandle(ref, () => ({ focus }));

  const send = async (sure = false) => {
    if (sending || uploads.busy || (!body.trim() && !uploads.ids.length)) return;
    if (!sure && looksSecret(body)) return setWarning("ask");
    setWarning(null);
    setSending(true);
    const text = body;
    // The next one can be written while this one is on its way.
    setBody("");
    const { value, error } = await sendAction(channel, { body: text, files: uploads.ids, replyToId: replyTo?.id ?? null }).catch(() => ({ value: undefined, error: "Not sent. Check your connection and try again." }));
    setSending(false);
    if (!value) {
      setBody((now) => (now ? `${text}\n${now}` : text));
      return void toast.error(error ?? "Not sent. Try again.");
    }
    told.current = 0;
    uploads.clear();
    onReplyDone();
    onSent(value);
  };
  const typing = () => {
    if (Date.now() - told.current < TYPING_EVERY) return;
    told.current = Date.now();
    void fetch(`/api/chat/typing?${new URLSearchParams({ channel })}`, { method: "POST" }).catch(() => undefined);
  };
  return (
    <form
      ref={form} aria-label="New message" {...fileEvents(uploads)}
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
      className="space-y-2 border-t border-line p-3"
    >
      {replyTo && (
        <div className="type-hint flex items-center gap-2 border-s-2 border-brand ps-2 text-muted">
          <Reply size={14} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">Answer to <span className="font-medium text-fg-2">{replyTo.author.name}</span>: {replyTo.body.replace(/\s+/g, " ") || "a file"}</span>
          <button type="button" aria-label="Don't answer this message" onClick={onReplyDone} className="rounded-control p-1 hover:bg-surface-3 hover:text-fg"><X size={14} aria-hidden /></button>
        </div>
      )}
      <UploadList uploads={uploads} />
      <div className="flex items-end gap-1.5">
        <AttachButton uploads={uploads} compact />
        <div className="min-w-0 flex-1">
          <MessageField
            aria-label={`Message to ${name}`} placeholder={`Message ${name}`} value={body} people={people} rows={1} maxLength={MAX_MESSAGE} className="max-h-48"
            onValue={(text) => {
              setBody(text);
              if (text.trim()) typing();
            }}
            onKeyDown={(e) => {
              if (e.key === "Escape" && replyTo) onReplyDone();
              // While someone picks a character of another language, Enter belongs to that.
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || !hasKeyboard()) return;
              e.preventDefault();
              void send();
            }}
          />
        </div>
        <Button type="submit" size="icon" aria-label="Send" title="Send" disabled={sending || uploads.busy || (!body.trim() && !uploads.ids.length)}><ArrowUp /></Button>
      </div>
      <p className="type-hint text-hint pointer-coarse:hidden">Enter sends, Shift + Enter makes a new line, @ mentions someone.</p>
      <Dialog open={warning === "ask"} onOpenChange={(o) => !o && setWarning(null)} title="Passwords belong in Accounts" description="This message looks like it has a password in it. In the chat everyone in the channel could read it, and it would stay there.">
        <div className="flex flex-wrap gap-2">
          {save && <Button onClick={() => setWarning("save")}>Save it in Accounts</Button>}
          <Button variant="secondary" onClick={() => { setWarning(null); setTimeout(focus); }}>Change the message</Button>
          <Button variant="ghost" onClick={() => void send(true)}>It isn&apos;t one, send it</Button>
        </div>
      </Dialog>
      {warning === "save" && save?.(body, () => setWarning(null), () => { setWarning(null); setBody(""); })}
    </form>
  );
}
