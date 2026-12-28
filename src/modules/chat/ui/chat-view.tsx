"use client";

import { ArrowDown, ArrowLeft, ArrowUpRight, ExternalLink, Hash, MessageCircle, Radio, Search, Ticket, Users, WifiOff, X } from "lucide-react";
import Link from "next/link";
import { Fragment, useEffect, useEffectEvent, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { readAction } from "@/modules/chat/actions";
import type { ChannelView, MessageView } from "@/modules/chat/service";
import { cn } from "@/ui/cn";
import { formatDate } from "@/ui/format";
import { Avatar, Button, Input, textLink } from "@/ui/kit";
import { useLive, useLiveState } from "@/ui/live-feed";
import { tick } from "@/ui/sound";
import { Popover } from "@/ui/menu";
import { Composer, type ComposerHandle } from "./composer";
import { Message } from "./message";
import { searchChannel, useMessages, type MessagePage } from "./use-messages";

/** Messages this close to each other show the name once. */
const TOGETHER = 5 * 60_000;
const NEAR = 80;
const TYPING_FOR = 5000;
const never = () => () => {};

export interface ChatViewProps {
  channel: ChannelView;
  start: MessagePage;
  me: string;
  tz: string;
  /** Someone was sent to this message. */
  at?: number;
  /** Inside the page of its site: the name is there already. */
  embedded?: boolean;
  /** The dialog that makes a ticket from a message. Null for people who can't. */
  ticket: ((m: MessageView, close: () => void) => ReactNode) | null;
  save: Parameters<typeof Composer>[0]["save"];
  cards?: Parameters<typeof Message>[0]["cards"];
  note?: Parameters<typeof Message>[0]["note"];
  /** Of the site. Null for people who don't see tickets. */
  openTickets?: { count: number; href: string; /** One for each type. */ badges?: ReactNode } | null;
}

function dayWord(iso: string, day: (iso: string) => string) {
  const ago = (days: number) => day(new Date(Date.now() - days * 86_400_000).toISOString());
  return day(iso) === ago(0) ? "Today" : day(iso) === ago(1) ? "Yesterday" : day(iso);
}

/** One channel: what was said, and the field to say something. */
export function ChatView({ channel: c, start, me, tz, at, embedded, ticket, save, cards, note, openTickets }: ChatViewProps) {
  const list = useMessages(c.key, start);
  const { messages, hasOlder, hasNewer } = list;
  const { connected, online } = useLiveState();
  const touch = useSyncExternalStore(never, () => window.matchMedia("(pointer: coarse)").matches, () => false);
  const box = useRef<HTMLDivElement>(null);
  const composer = useRef<ComposerHandle>(null);
  const [replyTo, setReplyTo] = useState<MessageView | null>(null);
  const [turning, setTurning] = useState<MessageView | null>(null);
  const [marked, setMarked] = useState<number | null>(at ?? null);
  const [away, setAway] = useState(false);
  const [found, setFound] = useState<MessageView[] | null>(null);
  const [words, setWords] = useState<string | null>(null);
  const [typing, setTyping] = useState<Record<string, { name: string; until: number }>>({});

  /* ---------- Where the list stands ---------- */

  const atEnd = useRef(true);
  /** Set before older messages come in on top, so what someone reads doesn't move. */
  const hold = useRef<{ row: Element; top: number } | null>(null);
  const goTo = useRef<number | "new" | null>(at ?? (c.firstUnread === null ? null : "new"));
  const toEnd = () => box.current && (box.current.scrollTop = box.current.scrollHeight);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (goTo.current !== null) {
      const target = el.querySelector<HTMLElement>(goTo.current === "new" ? "[data-new]" : `#m${goTo.current}`);
      goTo.current = null;
      if (target) {
        el.scrollTop += target.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 3;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < NEAR;
        return;
      }
    }
    if (hold.current !== null) {
      el.scrollTop += hold.current.row.getBoundingClientRect().top - hold.current.top;
      hold.current = null;
    } else if (atEnd.current && !hasNewer) toEnd();
  }, [messages, hasNewer]);
  // Pictures, a longer field under it and a smaller window change the room.
  useEffect(() => {
    const watch = new ResizeObserver(() => atEnd.current && toEnd());
    if (box.current) watch.observe(box.current);
    return () => watch.disconnect();
  }, []);

  const older = async () => {
    if (!hasOlder || hold.current !== null) return;
    const row = box.current?.querySelector("li[id]");
    if (!row) return;
    hold.current = { row, top: row.getBoundingClientRect().top };
    if (!(await list.older())) hold.current = null;
  };
  const onScroll = () => {
    const el = box.current;
    if (!el) return;
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    atEnd.current = left < NEAR && !hasNewer;
    setAway(left > 400 || hasNewer);
    if (el.scrollTop < 200) void older();
    if (left < 200 && hasNewer) void list.newer();
    read();
  };
  const latest = async () => {
    atEnd.current = true;
    setMarked(null);
    if (hasNewer) await list.latest();
    else toEnd();
    setAway(false);
  };
  const jump = async (seq: number) => {
    setMarked(seq);
    setWords(null);
    setFound(null);
    atEnd.current = false;
    if (!messages.some((m) => m.seq === seq)) {
      goTo.current = seq;
      await list.around(seq);
    } else requestAnimationFrame(() => box.current?.querySelector(`#m${seq}`)?.scrollIntoView({ block: "center" }));
  };

  /* ---------- What was read ---------- */

  const readTo = useRef(0);
  const last = messages.at(-1)?.seq ?? 0;
  const read = () => {
    // On a phone the channel can be on the page without being shown.
    if (document.visibilityState !== "visible" || !atEnd.current || hasNewer || last <= readTo.current || !box.current?.offsetParent) return;
    readTo.current = last;
    void readAction(c.key, last);
  };
  const readNow = useEffectEvent(read);
  useEffect(() => readNow(), [last, hasNewer, words]);
  useEffect(() => {
    const look = () => readNow();
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, []);

  // Between the moment the server made the page and the moment it listens, something may have been said.
  const catchUp = useEffectEvent(() => void list.catchUp());
  useEffect(() => catchUp(), []);

  /* ---------- Who is writing ---------- */

  useLive("typing", (t: { channel: string; id: string; name: string }) => t.channel === c.key && setTyping((all) => ({ ...all, [t.id]: { name: t.name, until: Date.now() + TYPING_FOR } })));
  useLive("chat", (m: MessageView) => setTyping((all) => (all[m.author.id] ? Object.fromEntries(Object.entries(all).filter(([id]) => id !== m.author.id)) : all)));
  // Changed messages come the same way, so only what is after the last one is new.
  useLive("chat", (m: MessageView) => m.channel === c.key && m.kind === "message" && !m.mine && m.seq > last && !document.hidden && tick());
  const writing = Object.values(typing);
  useEffect(() => {
    if (!writing.length) return;
    const timer = setInterval(() => setTyping((all) => Object.fromEntries(Object.entries(all).filter(([, t]) => t.until > Date.now()))), 1000);
    return () => clearInterval(timer);
  }, [writing.length]);

  /* ---------- Search ---------- */

  useEffect(() => {
    if (!words?.trim()) return;
    let old = false;
    const timer = setTimeout(async () => {
      const result = await searchChannel(c.key, words);
      if (!old) setFound(result ?? []);
    }, 250);
    return () => {
      old = true;
      clearTimeout(timer);
    };
  }, [words, c.key]);
  const closeSearch = () => {
    setWords(null);
    setFound(null);
  };

  const onlineHere = c.people.filter((p) => online.some((o) => o.id === p.id));
  const day = (iso: string) => formatDate(iso, tz, false);
  const dayName = (iso: string) => dayWord(iso, day);
  const Heading = embedded ? "h2" : "h1";
  const others = c.people.filter((p) => p.id !== me);
  return (
    <section aria-label={`Chat of ${c.name}`} className="flex h-full min-h-0 flex-col overflow-hidden rounded-card border border-line bg-surface-1">
      <header className="flex min-h-14 flex-wrap items-center gap-x-2 gap-y-1 border-b border-line px-3 py-2">
        {!embedded && <Link href="/chat" aria-label="All channels" className="rounded-control p-2 text-muted hover:bg-surface-3 hover:text-fg lg:hidden"><ArrowLeft size={16} aria-hidden /></Link>}
        <div className="min-w-0 flex-1">
          <Heading className="type-heading flex min-w-0 items-center gap-1.5">{!c.siteId && <Hash size={16} aria-hidden className="shrink-0 text-muted" />}<span className="truncate">{embedded ? "Chat about this site" : c.name}</span></Heading>
          {!c.siteId && <p className="type-hint truncate text-muted">Everyone in the team</p>}
          {c.url && !embedded && <a href={c.url} target="_blank" rel="noreferrer" className="type-hint inline-flex max-w-full items-center gap-1 text-muted hover:text-brand"><span className="truncate">{c.domain}</span> <ExternalLink size={12} aria-hidden className="shrink-0" /><span className="sr-only"> (opens the site)</span></a>}
        </div>
        {openTickets?.badges && <span className="max-md:hidden">{openTickets.badges}</span>}
        {openTickets && (
          <Link href={openTickets.href} className="type-hint flex h-7 items-center gap-1 rounded-full border border-line-strong bg-surface-2 px-2.5 font-medium whitespace-nowrap text-fg-2 hover:border-brand hover:text-fg">
            <Ticket size={14} aria-hidden /> <span className="num">{openTickets.count}</span> <span className="max-sm:sr-only">open ticket{openTickets.count === 1 ? "" : "s"}</span>
          </Link>
        )}
        <span role="status" className={cn("type-hint flex items-center gap-1 font-medium whitespace-nowrap", connected ? "text-ok-text" : "text-muted")}>{connected ? <><Radio size={14} aria-hidden /> <span className="max-sm:sr-only">Live</span></> : <><WifiOff size={14} aria-hidden /> <span className="max-sm:sr-only">Connecting…</span></>}</span>
        <Popover
          label="People in this channel" align="end" className="max-h-80 w-64 overflow-y-auto p-2"
          trigger={<Button variant="ghost" aria-label={`${c.people.length} people, ${onlineHere.length} online`} className="px-2"><Users /> <span className="num">{c.people.length}</span></Button>}
        >
          <ul>{[...c.people].sort((a, b) => Number(onlineHere.some((o) => o.id === b.id)) - Number(onlineHere.some((o) => o.id === a.id))).map((p) => (
            <li key={p.id} className="flex items-center gap-2 px-1 py-1 text-fg-2"><Avatar name={p.name} /> <span className="min-w-0 flex-1 truncate">{p.name}{p.id === me && " (you)"}</span>{onlineHere.some((o) => o.id === p.id) && <span className="type-hint flex items-center gap-1 text-ok-text"><span aria-hidden className="size-1.5 rounded-full bg-ok" /> online</span>}</li>
          ))}</ul>
        </Popover>
        <Button variant="ghost" size="icon" aria-label="Search in this channel" title="Search" aria-pressed={words !== null} onClick={() => (words === null ? setWords("") : closeSearch())}><Search /></Button>
      </header>
      {words !== null && (
        <div className="flex items-center gap-2 border-b border-line p-2">
          <Input autoFocus type="search" aria-label="Search in this channel" placeholder="Search in this channel" value={words} onChange={(e) => { setWords(e.target.value); if (!e.target.value.trim()) setFound(null); }} onKeyDown={(e) => e.key === "Escape" && closeSearch()} />
          <Button variant="ghost" size="icon" aria-label="Close the search" onClick={closeSearch}><X /></Button>
        </div>
      )}
      {found && (
        <div className="min-h-0 flex-1 overflow-y-auto">
          {found.length ? (
            <ul className="divide-y divide-line">{found.map((m) => (
              <li key={m.id}><button type="button" onClick={() => void jump(m.seq)} className="flex w-full items-start gap-3 px-4 py-3 text-start hover:bg-surface-3 focus-visible:-outline-offset-2"><Avatar name={m.author.name} /><span className="min-w-0 flex-1"><span className="flex flex-wrap gap-x-2"><span className="type-label">{m.author.name}</span> <span className="num type-hint text-hint">{formatDate(m.at, tz)}</span></span><span dir="auto" className="line-clamp-2 text-fg-2 wrap-anywhere">{m.body}</span></span></button></li>
            ))}</ul>
          ) : <p className="p-8 text-center text-muted">No message with these words.</p>}
        </div>
      )}
      <div className={cn("relative min-h-0 flex-1", found && "hidden")}>
        <div ref={box} onScroll={onScroll} tabIndex={0} role="log" aria-label="Messages" className="h-full overflow-y-auto pb-3 [overflow-anchor:none] focus-visible:-outline-offset-2 [scrollbar-width:thin]">
          {messages.length ? (
            <ol className={cn(!hasOlder && "pt-3")}>
              {hasOlder && <li className="type-hint py-3 text-center text-hint">Loading older messages…</li>}
              {messages.map((m, i) => {
                const before = messages[i - 1];
                const newDay = !before || day(before.at) !== day(m.at);
                const isNew = m.seq === c.firstUnread;
                const first = newDay || isNew || !!m.replyTo || before.kind === "note" || before.author.id !== m.author.id || Date.parse(m.at) - Date.parse(before.at) > TOGETHER;
                return (
                  <Fragment key={m.id}>
                    {newDay && <li className="type-hint flex items-center gap-3 px-4 pt-5 pb-1 text-muted"><hr className="flex-1 border-line" /><span suppressHydrationWarning className="rounded-full border border-line bg-surface-2 px-2.5 py-0.5 font-medium">{dayName(m.at)}</span><hr className="flex-1 border-line" /></li>}
                    {isNew && <li data-new className="type-hint flex items-center gap-3 px-4 pt-3 font-medium text-brand"><hr className="flex-1 border-brand" />New messages<hr className="flex-1 border-brand" /></li>}
                    <Message
                      cards={cards} note={note}
                      message={m} first={first} marked={m.seq === marked} tz={tz} people={c.people} mayWrite={c.mayWrite} touch={touch} onJump={(seq) => void jump(seq)}
                      onReply={() => { setReplyTo(m); setTimeout(() => composer.current?.focus()); }}
                      onTicket={ticket && (() => setTimeout(() => setTurning(m)))}
                    />
                  </Fragment>
                );
              })}
            </ol>
          ) : (
            <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center text-muted">
              <span aria-hidden className="flex size-12 items-center justify-center rounded-full bg-surface-2 text-hint"><MessageCircle size={22} /></span>
              <p>{c.siteId ? `No messages yet about ${c.name}.` : "No messages yet. Say hello to the team."}</p>
              {openTickets && openTickets.count > 0 && <Link href={openTickets.href} className={`${textLink} inline-flex items-center gap-1`}>Open tickets: <span className="num">{openTickets.count}</span> <ArrowUpRight size={14} aria-hidden /></Link>}
            </div>
          )}
        </div>
        {away && <Button variant="secondary" onClick={() => void latest()} className="absolute inset-x-0 bottom-3 mx-auto w-fit"><ArrowDown /> Newest messages</Button>}
      </div>
      <p aria-live="polite" className="type-hint h-5 truncate px-4 text-hint">{writing.length > 0 && (writing.length === 1 ? `${writing[0]!.name} is typing…` : writing.length === 2 ? `${writing[0]!.name} and ${writing[1]!.name} are typing…` : "Several people are typing…")}</p>
      {c.mayWrite
        ? <Composer ref={composer} channel={c.key} name={c.name} people={others} replyTo={replyTo} onReplyDone={() => setReplyTo(null)} save={save} onSent={(m) => { atEnd.current = true; if (hasNewer) void list.latest(); else list.merge([m]); }} />
        : <p className="border-t border-line p-4 text-center text-muted">You can read this channel, but not write in it.</p>}
      {turning && ticket?.(turning, () => setTurning(null))}
    </section>
  );
}
