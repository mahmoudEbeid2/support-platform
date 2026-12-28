"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { MAX_MESSAGE } from "@/modules/chat/constants";
import type { MessageView } from "@/modules/chat/service";
import { ChatView, type ChatViewProps } from "@/modules/chat/ui/chat-view";
import { knownLinks, LinkCard } from "@/modules/links/ui/link-card";
import { TicketChatCard, TicketDoneLine } from "@/modules/tickets/ui/chat-card";
import { NewTicketDialog, type TicketStart } from "@/modules/tickets/ui/new-ticket";
import { readLogin, readMailboxes } from "@/modules/vault/paste";
import { AccountDialog } from "@/modules/vault/ui/account-dialog";
import { ImportMailboxes } from "@/modules/vault/ui/mailbox-dialog";
import { useLive } from "@/ui/live-feed";
import { toast } from "@/ui/toast";
import { linkContextAction } from "../links/actions";
import { AddLinkDialog } from "../links/link-dialogs";
import { prepareTicketAction, saveContextAction, turnIntoTicketAction } from "./actions";

/** The chat together with what it opens from the other modules. */
export function ChatScreen({ mayTicket, maySave, mayLink, ...chat }: Omit<ChatViewProps, "ticket" | "save" | "cards" | "note"> & { mayTicket: boolean; maySave: boolean; /** Keep a link with the links of the site. */ mayLink: boolean }) {
  const { siteId } = chat.channel;
  const router = useRouter();
  // The number of open tickets.
  useLive("chat", (m: MessageView) => m.data && m.channel === chat.channel.key && router.refresh());
  const [url, setUrl] = useState<string | null>(null);
  return (
    <>
      <ChatView
        {...chat}
        ticket={mayTicket ? (m, close) => <TurnIntoTicket key={m.id} message={m} siteId={siteId} close={close} /> : null}
        save={maySave ? (text, close, saved) => <SaveSecret text={text} siteId={siteId} close={close} saved={saved} /> : null}
        note={(d, time) => (d.type === "ticket" ? <TicketChatCard {...d} time={time} /> : <TicketDoneLine {...d} time={time} />)}
        cards={(m) => knownLinks(m.body).map((u) => <LinkCard key={u} url={u} onSave={mayLink && siteId ? () => setUrl(u) : null} />)}
      />
      {url && siteId && <SaveLink key={url} url={url} siteId={siteId} close={() => setUrl(null)} />}
    </>
  );
}

/** Asks the server once, when the dialog is wanted. */
function useAnswer<T>(ask: () => Promise<{ value?: T; error?: string }>, failed: () => void) {
  const [value, setValue] = useState<T | null>(null);
  useEffect(() => {
    let over = false;
    void ask().catch(() => ({ value: undefined, error: undefined })).then((a) => {
      if (over) return;
      if (a.value) return setValue(a.value);
      toast.error(a.error ?? "Something went wrong. Try again.");
      failed();
    });
    return () => { over = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- only when it opens
  }, []);
  return value;
}

/** The first line, without the signs of Markdown. */
const titleOf = (body: string) => (body.split("\n").find((l) => l.trim()) ?? "").replace(/^[\s>#*+-]+/, "").replace(/[*_`~]+/g, "").trim().slice(0, 120);

function TurnIntoTicket({ message: m, siteId, close }: { message: MessageView; siteId: string | null; close: () => void }) {
  const ready = useAnswer(() => prepareTicketAction(m.id), close);
  if (!ready) return null;
  const start: TicketStart = { title: titleOf(m.body), description: m.body.slice(0, MAX_MESSAGE), files: ready.files, action: turnIntoTicketAction.bind(null, m.id) };
  return <NewTicketDialog options={ready.options} siteId={siteId ?? undefined} start={start} open onOpenChange={(open) => !open && close()} />;
}

function SaveLink({ url, siteId, close }: { url: string; siteId: string; close: () => void }) {
  const context = useAnswer(linkContextAction, close);
  return context && <AddLinkDialog context={context} siteId={siteId} start={{ url }} open onClose={close} />;
}

/** A mailbox when the text has one and this is the channel of a site, otherwise an account. */
function SaveSecret({ text, siteId, close, saved }: { text: string; siteId: string | null; close: () => void; saved: () => void }) {
  const ready = useAnswer(() => saveContextAction(siteId), close);
  if (!ready) return null;
  if (ready.mail && readMailboxes(text).length) return <ImportMailboxes site={ready.mail} problem={ready.problem} text={text} onClose={close} onSaved={saved} />;
  return ready.account && <AccountDialog start={{ kind: "other", ...readLogin(text) }} context={ready.account} stay onClose={close} onSaved={saved} />;
}
