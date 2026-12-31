"use client";

import type { FormState } from "@/core/actions";
import { Bell, Building, CalendarClock, ChevronsUpDown, Circle, Clock, Globe, KeyRound, LayoutDashboard, Link2, List, LogOut, Mail, Menu, MessageCircle, PanelLeftClose, PanelLeftOpen, Plus, Settings, Shield, Ticket, UserRound, Users, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState, useSyncExternalStore, useTransition, type ReactNode } from "react";
import type { Inbox } from "@/core/inbox/service";
import type { LiveStatus } from "@/core/jobs/service";
import { Alerts, SoundPill } from "./alerts";
import { cn } from "./cn";
import { CommandPalette } from "./command";
import { Breadcrumb, CrumbProvider } from "./crumbs";
import { Sheet } from "./dialog";
import { Avatar, Button } from "./kit";
import { Count, InboxBell, InboxProvider, useInbox } from "./inbox";
import { LiveBadge } from "./live";
import { LiveFeed, useLiveState } from "./live-feed";
import { DropdownMenu } from "./menu";
import { RAIL_COOKIE, type RailState } from "./rail";
import type { QuietHours } from "./sound-rules";
import { Tooltip } from "./tooltip";

const icons: Record<string, LucideIcon> = { dashboard: LayoutDashboard, calendar: CalendarClock, globe: Globe, building: Building, users: Users, shield: Shield, clock: Clock, list: List, plus: Plus, settings: Settings, ticket: Ticket, key: KeyRound, mail: Mail, chat: MessageCircle, link: Link2 };
interface Page { label: string; href: string; icon: string; keywords?: string }
interface Nav { main: Page[]; admin: Page[]; searchOnly: Page[] }
interface Person { id: string; name: string; email: string; role: string }

const WIDE = "(min-width: 80rem)";
const onWide = (change: () => void) => {
  const query = window.matchMedia(WIDE);
  query.addEventListener("change", change);
  return () => query.removeEventListener("change", change);
};

/** `full` always shows the labels. Otherwise they follow the rail, and a tooltip says them while it is narrow. */
function NavLinks({ nav, full, tooltips, onNavigate }: { nav: Nav; full?: boolean; tooltips?: boolean; onNavigate?: () => void }) {
  const path = usePathname();
  const label = full ? "" : "hidden rail-open:inline";
  const tickets = useInbox()?.tickets ?? 0;
  const chat = Object.values(useLiveState().unread).reduce((a, b) => a + b, 0);
  return (
    <nav aria-label="Main" className="space-y-4">
      {[{ title: null, items: nav.main }, { title: "Admin", items: nav.admin }].filter((g) => g.items.length).map((g) => (
        <div key={g.title} className="space-y-1">
          {g.title && (
            <div className="flex h-5 items-center px-2.5">
              <p className={cn("type-hint text-hint", label)}>{g.title}</p>
              {!full && <hr className="w-full border-line-strong rail-open:hidden" />}
            </div>
          )}
          {g.items.map((item) => {
            const Icon = icons[item.icon] ?? Circle;
            const active = path === item.href || path.startsWith(`${item.href}/`);
            const count = item.href === "/tickets" ? tickets : item.href === "/chat" ? chat : 0;
            return (
              <Tooltip key={item.href} side="right" content={tooltips && (count ? `${item.label}, ${count} unread` : item.label)}>
                <Link
                  href={item.href}
                  aria-label={count ? `${item.label}, ${count} unread` : item.label}
                  aria-current={active ? "page" : undefined}
                  onClick={onNavigate}
                  className={cn("type-label relative flex h-9 items-center gap-2.5 rounded-control px-2.5 text-muted hover:bg-surface-3 hover:text-fg", active && "bg-surface-3 text-fg")}
                >
                  <Icon size={16} aria-hidden className="shrink-0" /> <span className={cn("truncate", label)}>{item.label}</span>
                  {count > 0 && <><Count n={count} className={cn("ms-auto", !full && "hidden rail-open:flex")} />{!full && <span aria-hidden className="absolute end-1.5 top-1.5 size-2 rounded-full bg-brand rail-open:hidden" />}</>}
                </Link>
              </Tooltip>
            );
          })}
        </div>
      ))}
    </nav>
  );
}

function UserMenu({ person, signOut, full, onNavigate }: { person: Person; signOut: () => Promise<void>; full?: boolean; onNavigate?: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  return (
    <DropdownMenu
      align="start"
      side="top"
      header={<><p className="type-label truncate text-fg">{person.name || person.email}</p>{person.name && <p className="type-hint truncate text-muted">{person.email}</p>}<p className="type-hint text-muted">{person.role}</p></>}
      groups={[[{ label: "Your account", icon: UserRound, onSelect: () => { router.push("/account"); onNavigate?.(); } }, { label: "Notifications", icon: Bell, onSelect: () => { router.push("/account#notifications"); onNavigate?.(); } }, { label: "Two-factor sign-in", icon: Shield, onSelect: () => { router.push("/account#2fa"); onNavigate?.(); } }], [{ label: "Sign out", icon: LogOut, disabled: pending, onSelect: () => start(signOut) }]]}
      trigger={
        <button type="button" aria-label="Your account" className="flex h-9 w-full items-center gap-2 rounded-control px-1 text-start hover:bg-surface-3">
          <Avatar name={person.name || person.email} />
          <span className={cn("min-w-0 flex-1", !full && "hidden rail-open:block")}>
            <span className="type-label block truncate">{person.name || person.email}</span>
            <span className="type-hint block truncate text-muted">{person.role}</span>
          </span>
          <ChevronsUpDown size={14} aria-hidden className={cn("shrink-0 text-hint", !full && "hidden rail-open:block")} />
        </button>
      }
    />
  );
}

const Brand = ({ title, full }: { title: string; full?: boolean }) => (
  <Link href="/" aria-label={title} className="flex items-center gap-2 rounded-control px-1">
    <span aria-hidden className="type-label flex size-7 shrink-0 items-center justify-center rounded-control bg-brand text-on-brand">{title.slice(0, 1).toUpperCase()}</span>
    <span className={cn("type-heading truncate", !full && "hidden rail-open:block")}>{title}</span>
  </Link>
);

/** The frame around every page: the rail (a sheet on a phone), the top bar and the content. */
export function Shell({ title, nav, sites, found, testLogin, person, live, rail, inbox, quiet, unread, signOut, children }: {
  title: string;
  nav: Nav;
  sites: { id: string; name: string; domain: string; /** What waits there. */ marks?: ReactNode }[];
  /** What else the search finds. */
  found: { label: string; icon: string; items: { href: string; label: string; hint?: string; keywords?: string; test?: string }[] }[];
  /** For what the search finds with `test`: whether that login works. */
  testLogin: (id: string) => Promise<FormState>;
  person: Person;
  live: LiveStatus | null;
  rail: RailState;
  /** Null for people who never get news. */
  inbox: Inbox | null;
  quiet: QuietHours;
  /** Chat messages, by channel. */
  unread: Record<string, number>;
  signOut: () => Promise<void>;
  children: ReactNode;
}) {
  const [state, setState] = useState(rail);
  const [menu, setMenu] = useState(false);
  const wide = useSyncExternalStore(onWide, () => window.matchMedia(WIDE).matches, () => false);
  const open = state === "auto" ? wide : state === "open";
  const pages = [...nav.main, ...nav.admin];

  const toggle = () => {
    const next = open ? "closed" : "open";
    setState(next);
    document.cookie = `${RAIL_COOKIE}=${next}; path=/; max-age=31536000; samesite=lax`;
  };

  return (
    <LiveFeed userId={person.id} unread={unread}><InboxProvider initial={inbox}><CrumbProvider>
      <Alerts userId={person.id} quiet={quiet} />
      <div data-rail={state} className="md:flex">
        <a href="#content" className="sr-only z-50 rounded-control bg-brand px-3 py-2 text-on-brand focus:not-sr-only focus:fixed focus:start-4 focus:top-4">Skip to content</a>
        <aside className="sticky top-0 hidden h-dvh w-[46px] shrink-0 flex-col gap-4 overflow-x-hidden overflow-y-auto border-e border-line bg-surface-1 px-1 pb-3 rail-open:w-52 rail-open:px-2 md:flex">
          <div className="flex h-14 shrink-0 items-center"><Brand title={title} /></div>
          <NavLinks nav={nav} tooltips={!open} />
          <div className="mt-auto space-y-1 pt-4">
            <Tooltip side="right" content={!open && "Expand menu"}>
              <button type="button" onClick={toggle} aria-label={open ? "Collapse menu" : "Expand menu"} className="type-label flex h-9 w-full items-center gap-2.5 rounded-control px-2.5 text-muted hover:bg-surface-3 hover:text-fg">
                <PanelLeftOpen size={16} aria-hidden className="shrink-0 rail-open:hidden" />
                <PanelLeftClose size={16} aria-hidden className="hidden shrink-0 rail-open:block" />
                <span className="hidden rail-open:inline">Collapse menu</span>
              </button>
            </Tooltip>
            <UserMenu person={person} signOut={signOut} />
          </div>
        </aside>
        <div className="min-w-0 flex-1">
          <header className="sticky top-0 z-30 flex h-14 items-center gap-2 border-b border-line bg-bg px-4 sm:gap-4 md:px-8">
            <Sheet
              open={menu}
              onOpenChange={setMenu}
              title={title}
              trigger={<Button variant="ghost" size="icon" aria-label="Menu" className="-ms-2 md:hidden"><Menu /></Button>}
            >
              <NavLinks nav={nav} full onNavigate={() => setMenu(false)} />
              <div className="mt-4 border-t border-line-strong pt-4"><UserMenu person={person} signOut={signOut} full onNavigate={() => setMenu(false)} /></div>
            </Sheet>
            <Breadcrumb pages={[...pages, { href: "/account", label: "Your account" }, { href: "/notifications", label: "Notifications" }]} />
            <LiveBadge initial={live} />
            {inbox && <SoundPill />}
            <InboxBell />
            <CommandPalette
              groups={[
                { label: "Pages", items: [...pages, ...nav.searchOnly].map((p) => ({ href: p.href, label: p.label, keywords: p.keywords, icon: icons[p.icon] ?? Circle })) },
                { label: "Sites", items: sites.map((s) => ({ href: `/sites/${s.id}`, label: s.name, hint: s.domain, icon: Globe, marks: s.marks })) },
                ...found.map((g) => ({ label: g.label, items: g.items.map(({ test, ...i }) => ({ ...i, icon: icons[g.icon] ?? Circle, ...(test && { action: { label: "Test login", run: () => testLogin(test) } }) })) })),
              ]}
            />
          </header>
          <main id="content" tabIndex={-1} className="px-4 py-6 outline-none md:px-8">
            <div className="mx-auto max-w-7xl">{children}</div>
          </main>
        </div>
      </div>
    </CrumbProvider></InboxProvider></LiveFeed>
  );
}
