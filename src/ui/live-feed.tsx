"use client";

import { createContext, useContext, useEffect, useEffectEvent, useState, type ReactNode } from "react";

/**
 * What the server says while the page is open. All tabs of a person share one
 * connection, because a browser only allows six to one address.
 */
interface Heard { event: string; data: unknown; id?: number }
const EVENTS = ["hello", "reset", "chat", "unread", "online", "typing", "inbox", "ticket", "onboarding"];
/** What a tab that opens later has to know at once. */
const KEPT = ["hello", "unread", "online"];

const listeners = new Set<(h: Heard) => void>();

function connect(userId: string) {
  const over = new AbortController();
  const name = `live:${userId}`;
  const tabs = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel(name);
  const kept = new Map<string, Heard>();
  let last: number | null = null;
  let source: EventSource | null = null;
  let again: ReturnType<typeof setTimeout> | undefined;
  const hear = (h: Heard) => {
    if (h.id !== undefined) last = h.id;
    for (const l of [...listeners]) l(h);
  };
  const pass = (h: Heard) => {
    if (KEPT.includes(h.event)) kept.set(h.event, h);
    if (h.event === "lost") kept.clear();
    hear(h);
    tabs?.postMessage(h);
  };
  const open = () => {
    // Also when this tab takes over from one that was closed: it goes on where that one was.
    source = new EventSource(`/api/live/stream${last === null ? "" : `?after=${last}`}`);
    for (const event of EVENTS) source.addEventListener(event, (e) => pass({ event, data: JSON.parse(e.data), ...(e.lastEventId && { id: Number(e.lastEventId) }) }));
    source.onerror = () => {
      pass({ event: "lost", data: null });
      // It tries again by itself, but not when the server said no.
      if (source?.readyState === EventSource.CLOSED) again = setTimeout(open, 20_000);
    };
  };
  if (tabs) {
    tabs.onmessage = (e: MessageEvent<Heard | "who">) => {
      if (e.data !== "who") hear(e.data);
      else if (source) for (const h of kept.values()) tabs.postMessage(h);
    };
    tabs.postMessage("who");
  }
  // Only on https and on localhost. Without it, each tab has its own connection.
  if (tabs && navigator.locks) {
    navigator.locks.request(name, { signal: over.signal }, () => new Promise<void>((done) => {
      open();
      over.signal.addEventListener("abort", () => done());
    })).catch(() => undefined);
  } else open();
  return () => {
    over.abort();
    clearTimeout(again);
    source?.close();
    tabs?.close();
  };
}

/** Calls `then` for one kind of news. "hello" also comes after every lost connection. */
export function useLive<T = unknown>(event: string, then: (data: T) => void) {
  const now = useEffectEvent((h: Heard) => {
    if (h.event === event) then(h.data as T);
  });
  useEffect(() => {
    const l = (h: Heard) => now(h);
    listeners.add(l);
    return () => void listeners.delete(l);
  }, []);
}

interface LiveState {
  connected: boolean;
  online: { id: string; name: string }[];
  /** Chat messages, by channel. */
  unread: Record<string, number>;
}
const Context = createContext<LiveState>({ connected: false, online: [], unread: {} });
export const useLiveState = () => useContext(Context);

export function LiveFeed({ userId, unread: initial, children }: { userId: string; unread: Record<string, number>; children: ReactNode }) {
  const [connected, setConnected] = useState(false);
  const [online, setOnline] = useState<LiveState["online"]>([]);
  const [unread, setUnread] = useState(initial);
  // The server sends it again after an action, and that is newer.
  const [seen, setSeen] = useState(initial);
  if (seen !== initial) {
    setSeen(initial);
    setUnread(initial);
  }
  useLive("hello", () => setConnected(true));
  useLive("lost", () => setConnected(false));
  useLive<LiveState["online"]>("online", setOnline);
  useLive<LiveState["unread"]>("unread", setUnread);
  useEffect(() => connect(userId), [userId]);
  return <Context value={{ connected, online, unread }}>{children}</Context>;
}
