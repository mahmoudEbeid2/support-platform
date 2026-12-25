"use client";

import { ArrowRight, Bell, Check, CheckCheck, Hand } from "lucide-react";
import Link from "next/link";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { markAllReadAction, markReadAction, takeAction } from "@/core/inbox/actions";
import { INBOX_TAB_LABELS, INBOX_TABS, type InboxTab } from "@/core/inbox/constants";
import type { Inbox, InboxItem } from "@/core/inbox/service";
import { cn } from "./cn";
import { useAction } from "./form";
import { Ago } from "./health";
import { Button } from "./kit";
import { useLive } from "./live-feed";
import { Popover } from "./menu";
import { NewsIcon } from "./news";

const Context = createContext<Inbox | null>(null);
/** Null for people who never get news. */
export const useInbox = () => useContext(Context);

const ask = async (tab: InboxTab = "all"): Promise<Inbox | null> => {
  const res = await fetch(`/api/inbox?tab=${tab}`).catch(() => null);
  return res?.ok ? res.json() : null;
};

/** Asks for news when the server says so, every minute while the tab is visible, and when someone comes back to it. */
export function InboxProvider({ initial, children }: { initial: Inbox | null; children: ReactNode }) {
  const [inbox, setInbox] = useState(initial);
  // The server sends it again after every action, and that is newer than the last answer here.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setInbox(initial);
  }
  const on = initial !== null;
  useLive("inbox", async () => {
    const news = on ? await ask() : null;
    if (news) setInbox(news);
  });
  useEffect(() => {
    if (!on) return;
    const refresh = async () => {
      if (document.hidden) return;
      const news = await ask();
      if (news) setInbox(news);
    };
    const timer = setInterval(refresh, 60_000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [on]);
  return <Context value={inbox}>{children}</Context>;
}

const most = (n: number) => (n > 99 ? "99+" : n);

/** A count next to a word in the menu. */
export const Count = ({ n, className }: { n: number; className?: string }) => <span aria-hidden className={cn("num type-hint flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-brand px-1 text-on-brand", className)}>{most(n)}</span>;

/** One notification, in the bell and on its page. Clicking it opens what it is about. */
export function NewsItem({ item: i, onOpen, onChange }: { item: InboxItem; onOpen?: () => void; onChange?: (id: string, change: Partial<InboxItem>) => void }) {
  const [pending, run] = useAction();
  return (
    <li className="relative flex items-start gap-3 px-4 py-3 hover:bg-surface-3">
      <span className="relative mt-0.5">
        <NewsIcon category={i.category} />
        {i.unread && <span aria-hidden className="absolute -end-1 -top-1 size-2 rounded-full bg-brand" />}
      </span>
      <div className="min-w-0 flex-1 space-y-0.5">
        <Link
          href={i.href} prefetch={false}
          onClick={() => {
            onOpen?.();
            if (i.unread) {
              onChange?.(i.id, { unread: false });
              void markReadAction(i.id);
            }
          }}
          className={cn("line-clamp-2 wrap-anywhere after:absolute after:inset-0", i.unread ? "type-label" : "text-muted")}
        >
          {i.unread && <span className="sr-only">Unread: </span>}{i.severity === "critical" && <span className="sr-only">Critical: </span>}<span className={cn(i.unread && i.severity === "critical" && "text-bad-text")}>{i.title}</span>
        </Link>
        {i.body && <p dir="auto" className="type-hint line-clamp-2 text-start wrap-anywhere text-muted">{i.body}</p>}
        <p className="type-hint text-hint">{i.site && `${i.site} · `}<Ago date={i.at} exact="" /></p>
        {i.ack && (
          <Button
            variant="secondary" disabled={pending} className="relative z-10 mt-1.5 h-7"
            onClick={() => run(async () => {
              const done = await takeAction(i.ack!);
              if (done?.ok) onChange?.(i.id, { ack: null, unread: false });
              return done;
            })}
          ><Hand /> I&apos;m on it</Button>
        )}
      </div>
      {i.unread && (
        <Button
          variant="ghost" size="icon" aria-label="Mark as read" title="Mark as read" disabled={pending} className="relative z-10 size-7"
          onClick={() => run(async () => {
            await markReadAction(i.id);
            onChange?.(i.id, { unread: false });
            return null;
          })}
        ><Check /></Button>
      )}
    </li>
  );
}

/** The bell in the top bar. */
export function InboxBell() {
  const inbox = useInbox();
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<InboxTab>("all");
  /** Of the other tabs. The first one is always there. */
  const [found, setFound] = useState<{ tab: InboxTab; items: InboxItem[] } | null>(null);
  const [pending, run] = useAction();
  if (!inbox) return null;
  const { unread } = inbox;
  const items = tab === "all" ? inbox.items : found?.tab === tab ? found.items : null;
  const show = async (next: InboxTab) => {
    setTab(next);
    if (next === "all") return;
    const news = await ask(next);
    if (news) setFound({ tab: next, items: news.items });
  };
  const change = (id: string, c: Partial<InboxItem>) => setFound((f) => f && { ...f, items: f.items.map((i) => (i.id === id ? { ...i, ...c } : i)) });
  return (
    <Popover
      label="Notifications" align="end" className="w-[26rem] p-0" open={open}
      onOpenChange={(o) => {
        setOpen(o);
        if (o) void show("all");
      }}
      trigger={
        <Button variant="ghost" size="icon" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} className="relative">
          <Bell />
          {unread > 0 && <Count n={unread} className="absolute -end-0.5 -top-0.5" />}
        </Button>
      }
    >
      <div className="flex min-h-12 items-center justify-between gap-2 px-4 py-1">
        <h2 className="type-label">Notifications</h2>
        {unread > 0 && (
          <Button
            variant="ghost" disabled={pending}
            onClick={() => run(async () => {
              const done = await markAllReadAction();
              setFound((f) => f && { ...f, items: f.items.map((i) => ({ ...i, unread: false })) });
              return done;
            }, "All read.")}
          ><CheckCheck /> Mark all read</Button>
        )}
      </div>
      <div role="group" aria-label="Show" className="flex gap-4 overflow-x-auto border-b border-line-strong px-4 [scrollbar-width:none]">
        {INBOX_TABS.map((t) => (
          <button key={t} type="button" aria-pressed={t === tab} onClick={() => void show(t)} className={cn("type-label border-b-2 border-transparent pb-2 whitespace-nowrap text-muted hover:text-fg focus-visible:-outline-offset-2", t === tab && "border-brand text-fg")}>{INBOX_TAB_LABELS[t]}</button>
        ))}
      </div>
      <div className="max-h-[min(28rem,60dvh)] overflow-y-auto">
        {items?.length ? (
          <ul className="divide-y divide-line-strong">{items.map((i) => <NewsItem key={i.id} item={i} onOpen={() => setOpen(false)} onChange={change} />)}</ul>
        ) : <p className="px-4 py-8 text-center text-muted">{!items ? "Loading…" : tab === "all" ? "Nothing new. News for you will show here." : "Nothing here."}</p>}
      </div>
      <Link href="/notifications" onClick={() => setOpen(false)} className="type-label flex items-center justify-center gap-1.5 border-t border-line-strong py-2.5 text-brand hover:bg-surface-3">All notifications <ArrowRight size={14} aria-hidden /></Link>
    </Popover>
  );
}
