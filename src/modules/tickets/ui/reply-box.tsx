"use client";

import { useRef, useState } from "react";
import { replyAction } from "@/modules/tickets/actions";
import { AttachButton, fileEvents, UploadList, useUploads } from "@/ui/files";
import { useAction } from "@/ui/form";
import { Button } from "@/ui/kit";
import { MessageField } from "@/ui/message-field";
import { firstName } from "./labels";

/** `sendBackTo`: whose turn it can be next. Null when there is nobody else, or when the ticket is done. */
export function ReplyBox({ number, people, sendBackTo }: { number: number; people: { id: string; name: string }[]; sendBackTo: string | null }) {
  const [body, setBody] = useState("");
  const uploads = useUploads("tickets");
  const [pending, run] = useAction();
  const box = useRef<HTMLFormElement>(null);
  const ready = !pending && !uploads.busy && (!!body.trim() || uploads.ids.length > 0);
  const send = (sendBack: boolean) => {
    if (!ready) return;
    run(async () => {
      const result = await replyAction(number, body, uploads.ids, sendBack);
      if (result?.ok) {
        setBody("");
        uploads.clear();
      }
      return result;
    });
  };
  const back = sendBackTo && `Reply & send back to ${firstName(sendBackTo)}`;
  return (
    <form
      ref={box} aria-label="Reply" {...fileEvents(uploads)}
      onSubmit={(e) => {
        e.preventDefault();
        send(false);
      }}
      className="space-y-3 rounded-card border border-line bg-surface-1 p-4"
    >
      <MessageField
        aria-label="Your reply" placeholder="Write a reply. @ mentions someone, and pictures can be pasted." value={body} onValue={setBody} people={people} maxLength={20_000} disabled={pending}
        onKeyDown={(e) => {
          if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
            e.preventDefault();
            send(false);
          }
        }}
      />
      <UploadList uploads={uploads} />
      <div className="flex flex-wrap items-center gap-2">
        <AttachButton uploads={uploads} compact />
        <span className="type-hint text-hint max-sm:hidden">Markdown works</span>
        <div className="ms-auto flex flex-wrap justify-end gap-2">
          <Button type="submit" variant={back ? "secondary" : "primary"} disabled={!ready}>{pending ? "Sending…" : "Reply"}</Button>
          {back && <Button disabled={!ready} title={sendBackTo ?? undefined} onClick={() => send(true)}>{back}</Button>}
        </div>
      </div>
    </form>
  );
}
