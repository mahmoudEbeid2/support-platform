"use client";

import { useRef, useState } from "react";
import type { MessageView } from "@/modules/chat/service";
import { useLive } from "@/ui/live-feed";

export interface MessagePage { messages: MessageView[]; hasOlder: boolean; hasNewer: boolean; rev: number }

async function ask<T>(channel: string, q: Record<string, string | number>): Promise<T | null> {
  const res = await fetch(`/api/chat/messages?${new URLSearchParams({ channel, ...Object.fromEntries(Object.entries(q).map(([k, v]) => [k, String(v)])) })}`).catch(() => null);
  return res?.ok ? res.json() : null;
}
export const searchChannel = async (channel: string, words: string) => (await ask<{ messages: MessageView[] }>(channel, { q: words }))?.messages ?? null;

/** The messages on the screen, kept up to date. */
export function useMessages(channel: string, start: MessagePage) {
  const [page, setPage] = useState(start);
  const loading = useRef(false);
  /** Everything up to here is known. */
  const rev = useRef(start.rev);

  const merge = (news: MessageView[]) => {
    const here = news.filter((m) => m.channel === channel);
    if (!here.length) return;
    for (const m of here) rev.current = Math.max(rev.current, m.rev);
    setPage((p) => {
      const all = new Map(p.messages.map((m) => [m.id, m]));
      let { hasNewer } = p;
      for (const m of here) {
        const old = all.get(m.id);
        if (old) {
          if (m.rev > old.rev) all.set(m.id, m);
        } else if (p.hasOlder && m.seq < (p.messages[0]?.seq ?? 0)) continue;
        // It isn't next to what is on the screen.
        else if (p.hasNewer) hasNewer = true;
        else all.set(m.id, m);
      }
      return { ...p, hasNewer, messages: [...all.values()].sort((a, b) => a.seq - b.seq) };
    });
  };
  const load = async (q: Record<string, number>, join: (p: MessagePage, news: MessagePage) => MessagePage) => {
    if (loading.current) return false;
    loading.current = true;
    const news = await ask<MessagePage>(channel, q);
    loading.current = false;
    if (news) setPage((p) => join(p, news));
    return !!news;
  };
  const first = page.messages[0]?.seq;
  const last = page.messages.at(-1)?.seq;
  const known = (p: MessagePage, news: MessagePage) => news.messages.filter((m) => !p.messages.some((x) => x.id === m.id));
  const older = () => load({ before: first ?? 0 }, (p, news) => ({ ...p, hasOlder: news.hasOlder, messages: [...known(p, news), ...p.messages] }));
  const newer = () => load({ after: last ?? 0 }, (p, news) => ({ ...p, hasNewer: news.hasNewer, messages: [...p.messages, ...known(p, news)] }));
  const around = (seq: number) => load({ around: seq }, (_, news) => news);
  const latest = () => load({}, (_, news) => news);

  /** What happened between two connections, or while the page was loading. */
  const catchUp = async () => {
    const news = await ask<{ cursor: number; messages: MessageView[]; reset: boolean }>(channel, { since: rev.current });
    if (!news) return;
    if (news.reset) await latest();
    else merge(news.messages);
    rev.current = Math.max(rev.current, news.cursor);
  };
  useLive("chat", (m: MessageView) => merge([m]));
  useLive("hello", () => void catchUp());
  useLive("reset", () => void latest());
  return { ...page, merge, older, newer, around, latest, catchUp };
}
