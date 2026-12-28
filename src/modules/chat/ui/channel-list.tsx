"use client";

import { Hash, Search } from "lucide-react";
import Link from "next/link";
import { useSelectedLayoutSegment } from "next/navigation";
import { useState, type ReactNode } from "react";
import { GENERAL, messagePath } from "@/modules/chat/constants";
import { previewOf } from "@/modules/chat/preview";
import type { Channels, MessageView } from "@/modules/chat/service";
import { cn } from "@/ui/cn";
import { Count } from "@/ui/inbox";
import { Avatar, Input } from "@/ui/kit";
import { useLive, useLiveState } from "@/ui/live-feed";
import { plain } from "@/ui/plain";
import { SiteIcon } from "@/ui/site-icon";

type Said = { at: string; text: string };
/** The time today, the day this week, otherwise the date. */
function shortTime(iso: string, timeZone: string) {
  const at = new Date(iso);
  const day = (d: Date) => d.toLocaleDateString("en-CA", { timeZone });
  const days = Math.round((Date.parse(day(new Date())) - Date.parse(day(at))) / 86_400_000);
  return new Intl.DateTimeFormat("en-GB", { timeZone, ...(days <= 0 ? { hour: "2-digit", minute: "2-digit" } : days < 7 ? { weekday: "short" } : { day: "numeric", month: "short" }) }).format(at);
}

/** With more sites than this, there is a field to find one. */
const MANY = 8;

const Group = ({ title, children }: { title: string; children: ReactNode }) => (
  <section className="space-y-1">
    <h2 className="type-hint px-2 font-medium text-hint">{title}</h2>
    {children}
  </section>
);

/** General and the sites, the ones with the last message first. */
export function ChannelList({ channels, tz, marks }: { channels: Channels; tz: string; /** What else there is to see about a site: its open tickets. */ marks: Record<string, ReactNode> }) {
  const open = useSelectedLayoutSegment();
  const { unread, online } = useLiveState();
  const [words, setWords] = useState("");
  /** Newer than what the page was loaded with. */
  const [news, setNews] = useState<Record<string, Said & { id: string; seq: number }>>({});
  useLive("chat", (m: MessageView) => setNews((n) => (m.seq >= (n[m.channel]?.seq ?? 0) ? { ...n, [m.channel]: { id: m.id, seq: m.seq, at: m.at, text: previewOf(m) } } : n)));
  const last = (key: string, loaded: Said | null): Said | null => (news[key] && news[key].at >= (loaded?.at ?? "") ? news[key] : loaded);
  const at = (s: Channels["sites"][number]) => last(s.id, s.last)?.at ?? "";
  const sites = channels.sites.filter((s) => plain(`${s.name} ${s.domain}`).includes(plain(words))).sort((a, b) => at(b).localeCompare(at(a)) || a.name.localeCompare(b.name));
  const row = (key: string, name: string, icon: ReactNode, hint: string, said: Said | null) => {
    const n = unread[key] ?? 0;
    return (
      <li key={key}>
        <Link
          href={messagePath(key === GENERAL ? null : key)} aria-current={open === key ? "page" : undefined} aria-label={n ? `${name}, ${n} unread` : name}
          className={cn("relative flex min-h-14 items-center gap-2.5 rounded-control px-2 py-1.5 text-fg-2 hover:bg-surface-3 hover:text-fg focus-visible:-outline-offset-2", (open === key || n > 0) && "text-fg", open === key && "bg-surface-3 before:absolute before:inset-y-2 before:start-0 before:w-0.75 before:rounded-full before:bg-brand")}
        >
          {icon}
          <span className="min-w-0 flex-1">
            <span className="flex items-baseline gap-1.5">
              <span dir="auto" className={cn("min-w-0 truncate text-start", n > 0 ? "font-semibold" : "font-medium")}>{name}</span>
              {hint !== name && <span className="type-hint min-w-8 flex-1 truncate text-hint">{hint}</span>}
              {said && <time dateTime={said.at} suppressHydrationWarning className={cn("num type-hint ms-auto shrink-0 whitespace-nowrap", n > 0 ? "text-brand" : "text-hint")}>{shortTime(said.at, tz)}</time>}
            </span>
            <span className="flex items-center gap-2">
              <span dir="auto" className={cn("type-hint min-w-0 flex-1 truncate text-start", n > 0 ? "text-fg-2" : "text-muted")}>{said?.text ?? "No messages yet"}</span>
              {marks[key]}
              {n > 0 && <Count n={n} />}
            </span>
          </span>
        </Link>
      </li>
    );
  };
  return (
    <nav aria-label="Channels" className="flex h-full flex-col rounded-card border border-line bg-surface-1">
      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-2 pt-3 [scrollbar-width:thin]">
        {channels.general && (
          <Group title="Team">
            <ul>{row(GENERAL, "General", <span aria-hidden className="flex size-8 shrink-0 items-center justify-center rounded-control border border-line-strong bg-surface-2 text-muted"><Hash size={16} /></span>, "Everyone in the team", last(GENERAL, channels.lastInGeneral))}</ul>
          </Group>
        )}
        <Group title="Sites">
          {channels.sites.length > MANY && (
            <div className="relative mx-1 my-2">
              <Search size={14} aria-hidden className="absolute start-3 top-2.75 text-hint" />
              <Input type="search" aria-label="Find a site" placeholder="Name or domain" value={words} onChange={(e) => setWords(e.target.value)} className="ps-8" />
            </div>
          )}
          {sites.length ? <ul>{sites.map((s) => row(s.id, s.name, <SiteIcon name={s.name} src={s.icon} />, s.domain, last(s.id, s.last)))}</ul> : <p className="px-2 py-1 text-muted">{words ? "No site with this name or domain." : "No sites yet."}</p>}
        </Group>
      </div>
      <div className="border-t border-line p-3">
        <h2 className="type-hint mb-2 flex items-center gap-1.5 font-medium text-hint"><span aria-hidden className="size-1.5 rounded-full bg-ok" /> Online now <span className="num">{online.length || ""}</span></h2>
        <ul className="flex max-h-24 flex-wrap gap-x-3 gap-y-1.5 overflow-y-auto">{online.map((p) => <li key={p.id} className="flex min-w-0 items-center gap-1.5 text-fg-2"><Avatar name={p.name} /> <span className="truncate">{p.name}</span></li>)}</ul>
      </div>
    </nav>
  );
}
