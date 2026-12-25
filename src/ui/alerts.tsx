"use client";

import { Hand, Volume2, X } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef } from "react";
import { markReadAction, takeAction } from "@/core/inbox/actions";
import type { InboxItem } from "@/core/inbox/service";
import { categoryColor } from "./charts";
import { cn } from "./cn";
import { useAction } from "./form";
import { useInbox } from "./inbox";
import { Button } from "./kit";
import { NEWS_LOOK } from "./news";
import { audioReady, play, quietNow, saveSound, setQuietHours, unlock, useSound, watchAudio } from "./sound";
import { isRinging, loudest, newsSince, SOUND_DEFAULTS, type QuietHours, type Seen } from "./sound-rules";
import { SAY_EVERY, TabLead, type TabChannel } from "./tab-lead";
import { toast } from "./toast";

const AGAIN_AFTER = 15_000;
const TOASTS_AT_ONCE = 3;
const STAYS = 10_000;

/** They look at it already. */
const isOpen = (i: InboxItem) => (i.category === "chat" || i.category === "tickets") && !document.hidden && location.pathname === new URL(i.href, location.origin).pathname;

function NewsToast({ item: i }: { item: InboxItem }) {
  const router = useRouter();
  const [pending, run] = useAction();
  const close = () => toast.dismiss(i.id);
  const open = () => {
    close();
    void markReadAction(i.id);
    router.push(i.href);
  };
  return (
    <div className="flex w-full items-start gap-2.5 py-0.5">
      <span aria-hidden style={categoryColor(NEWS_LOOK[i.category].color)} className="mt-1.5 size-2 shrink-0 rounded-full bg-current" />
      <div className="min-w-0 flex-1 space-y-2">
        <div>
          <p className={cn("type-label line-clamp-3 wrap-anywhere text-fg", i.severity === "critical" && "text-bad-text")}>{i.severity === "critical" && <span className="sr-only">Critical: </span>}{i.title}</p>
          {i.site && <p className="type-hint truncate text-muted">{i.site}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" className="h-7" onClick={open}>Open</Button>
          {i.ack && (
            <Button
              variant="secondary" className="h-7" disabled={pending}
              onClick={() => run(async () => {
                const done = await takeAction(i.ack!);
                if (done?.ok) close();
                return done;
              })}
            ><Hand /> I&apos;m on it</Button>
          )}
        </div>
      </div>
      <Button variant="ghost" size="icon" aria-label="Close" className="-me-1.5 size-7" onClick={close}><X /></Button>
    </div>
  );
}

const ICON = { plain: "/icons/icon-48.png", dot: "/icons/icon-48-dot.png" };

/** "(3) Support" and a dot on the icon, while nobody looks at the tab. */
function useTabBadge(unread: number) {
  useEffect(() => {
    const show = () => {
      const n = document.hidden ? unread : 0;
      const title = document.title.replace(/^\(\d+\+?\) /, "");
      const wanted = n ? `(${n > 99 ? "99+" : n}) ${title}` : title;
      if (document.title !== wanted) document.title = wanted;
      const icon = document.querySelector<HTMLLinkElement>('link[rel="icon"]');
      const href = n ? ICON.dot : ICON.plain;
      if (icon && icon.getAttribute("href") !== href) icon.setAttribute("href", href);
    };
    show();
    document.addEventListener("visibilitychange", show);
    return () => document.removeEventListener("visibilitychange", show);
  }, [unread]);
}

/** Toasts, sounds and the count on the tab, from the same news as the bell. */
export function Alerts({ userId, quiet }: { userId: string; quiet: QuietHours }) {
  const inbox = useInbox();
  const sound = useSound() ?? SOUND_DEFAULTS;
  const lead = useRef<TabLead>(null);
  const seen = useRef<Seen>(null);
  const shown = useRef(new Set<string>());
  /** When the alarm last started here. */
  const rang = useRef(0);
  useTabBadge(inbox?.unread ?? 0);

  useEffect(() => setQuietHours(quiet), [quiet]);

  useEffect(() => {
    const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(`tabs:${userId}`);
    const state = () => ({ visible: !document.hidden, audio: audioReady(), ...(!document.hidden && { at: Date.now() }) });
    const tab = new TabLead({ id: crypto.getRandomValues(new Uint32Array(2)).join("-"), at: 0, ...state() }, channel as TabChannel | null);
    lead.current = tab;
    const tell = () => tab.change(state());
    const leave = () => tab.leave();
    const timer = setInterval(() => tab.say(), SAY_EVERY);
    const silence = watchAudio(tell);
    document.addEventListener("visibilitychange", tell);
    window.addEventListener("focus", tell);
    window.addEventListener("pagehide", leave);
    return () => {
      leave();
      clearInterval(timer);
      silence();
      channel?.close();
      document.removeEventListener("visibilitychange", tell);
      window.removeEventListener("focus", tell);
      window.removeEventListener("pagehide", leave);
    };
  }, [userId]);

  // Turned on before: the first click anywhere is enough.
  const wants = sound.on === true;
  useEffect(() => {
    if (!wants) return;
    const ready = () => void unlock().then((ok) => ok && stop());
    const stop = () => ["pointerdown", "keydown"].forEach((e) => document.removeEventListener(e, ready));
    ["pointerdown", "keydown"].forEach((e) => document.addEventListener(e, ready));
    return stop;
  }, [wants]);

  const hear = useEffectEvent((items: InboxItem[]) => {
    const { fresh, seen: next } = newsSince(seen.current, items);
    seen.current = next;
    // Read or taken, here or anywhere else.
    for (const id of shown.current) {
      const i = items.find((x) => x.id === id);
      if (i?.unread && !i.over) continue;
      toast.dismiss(id);
      shown.current.delete(id);
    }
    const news = fresh.filter((i) => !isOpen(i));
    if (!news.length) return;
    if (lead.current?.is("toast")) {
      for (const i of news.slice(0, TOASTS_AT_ONCE).reverse()) {
        shown.current.add(i.id);
        toast.custom(() => <NewsToast item={i} />, { id: i.id, duration: i.severity === "critical" ? Infinity : STAYS });
      }
    }
    const level = loudest(news, sound, quietNow());
    if (level === "critical") rang.current = Date.now();
    if (level && lead.current?.is("sound")) void play(level);
  });
  const items = inbox?.items;
  useEffect(() => {
    if (items) hear(items);
  }, [items]);

  const ringing = isRinging(inbox?.alarms ?? [], sound);
  useEffect(() => {
    if (!ringing) return;
    // Looks every second, so a new one starts the fifteen seconds again in every tab.
    if (!rang.current) rang.current = Date.now();
    const timer = setInterval(() => {
      if (Date.now() - rang.current < AGAIN_AFTER) return;
      rang.current = Date.now();
      if (lead.current?.is("sound")) void play("critical");
    }, 1000);
    return () => clearInterval(timer);
  }, [ringing]);
  return null;
}

/** Until someone clicks it, or switches the sound off in the settings. */
export function SoundPill() {
  const sound = useSound();
  if (!sound || sound.on !== null) return null;
  const turnOn = () => {
    saveSound({ on: true });
    void play("info");
  };
  return (
    <button type="button" onClick={turnOn} aria-label="Turn on sound" className="type-hint flex h-7 shrink-0 items-center gap-1.5 rounded-full border border-brand bg-surface-2 px-2.5 font-medium whitespace-nowrap text-fg hover:bg-surface-3">
      <Volume2 size={14} aria-hidden /> <span className="max-sm:hidden">Turn on sound</span>
    </button>
  );
}
