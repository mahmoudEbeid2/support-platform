"use client";

import { AtSign, Bell, CalendarClock, Check, CheckCheck, Hourglass, MessageSquare, UserPlus, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { markAllReadAction, markReadAction } from "@/core/inbox/actions";
import type { Inbox } from "@/core/inbox/service";
import { cn } from "./cn";
import { useAction } from "./form";
import { Ago } from "./health";
import { Button } from "./kit";
import { Popover } from "./menu";

const Context = createContext<Inbox | null>(null);
/** Null for people who never get news. */
export const useInbox = () => useContext(Context);

/** Asks for news every minute while the tab is visible, and when someone comes back to it. */
export function InboxProvider({ initial, children }: { initial: Inbox | null; children: ReactNode }) {
  const [inbox, setInbox] = useState(initial);
  // The server sends it again after every action, and that is newer than the last answer here.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setInbox(initial);
  }
  const on = initial !== null;
  useEffect(() => {
    if (!on) return;
    const ask = async () => {
      if (document.hidden) return;
      const res = await fetch("/api/inbox").catch(() => null);
      if (res?.ok) setInbox(await res.json());
    };
    const timer = setInterval(ask, 60_000);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [on]);
  return <Context value={inbox}>{children}</Context>;
}

const ICONS: Record<string, LucideIcon> = { assigned: UserPlus, reply: MessageSquare, turn: Hourglass, mention: AtSign, due: CalendarClock };
const most = (n: number) => (n > 99 ? "99+" : n);

/** A count next to a word in the menu. */
export const Count = ({ n, className }: { n: number; className?: string }) => <span aria-hidden className={cn("num type-hint flex h-4.5 min-w-4.5 items-center justify-center rounded-full bg-brand px-1 text-on-brand", className)}>{most(n)}</span>;

/** The bell in the top bar. */
export function InboxBell() {
  const inbox = useInbox();
  const [open, setOpen] = useState(false);
  const [pending, run] = useAction();
  if (!inbox) return null;
  const { unread, items } = inbox;
  return (
    <Popover
      label="Notifications" align="end" className="w-96 p-0" open={open} onOpenChange={setOpen}
      trigger={
        <Button variant="ghost" size="icon" aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"} className="relative">
          <Bell />
          {unread > 0 && <Count n={unread} className="absolute -end-0.5 -top-0.5" />}
        </Button>
      }
    >
      <div className="flex min-h-12 items-center justify-between gap-2 border-b border-line-strong px-4 py-1">
        <h2 className="type-label">Notifications</h2>
        {unread > 0 && <Button variant="ghost" disabled={pending} onClick={() => run(markAllReadAction, "All read.")}><CheckCheck /> Mark all read</Button>}
      </div>
      {items.length ? (
        <ul className="max-h-[min(28rem,70dvh)] divide-y divide-line-strong overflow-y-auto">
          {items.map((i) => {
            const Icon = ICONS[i.kind] ?? Bell;
            return (
              <li key={i.id} className="relative flex items-start gap-3 px-4 py-3 hover:bg-surface-3">
                <Icon size={16} aria-hidden className={cn("mt-0.5 shrink-0", i.unread ? "text-brand" : "text-hint")} />
                <div className="min-w-0 flex-1 space-y-0.5">
                  <Link
                    href={i.href} prefetch={false}
                    onClick={() => {
                      setOpen(false);
                      if (i.unread) void markReadAction(i.id);
                    }}
                    className={cn("line-clamp-2 wrap-anywhere after:absolute after:inset-0", i.unread ? "type-label" : "text-muted")}
                  >
                    {i.unread && <span className="sr-only">Unread: </span>}{i.title}
                  </Link>
                  {i.body && <p dir="auto" className="type-hint line-clamp-2 text-start wrap-anywhere text-muted">{i.body}</p>}
                  <p className="type-hint text-hint">{i.site && `${i.site} · `}<Ago date={i.at} exact="" /></p>
                </div>
                {i.unread && <Button variant="ghost" size="icon" aria-label="Mark as read" title="Mark as read" disabled={pending} onClick={() => run(async () => { await markReadAction(i.id); return null; })} className="relative z-10 size-7"><Check /></Button>}
              </li>
            );
          })}
        </ul>
      ) : <p className="px-4 py-8 text-center text-muted">Nothing new. Replies and tickets for you will show here.</p>}
    </Popover>
  );
}
