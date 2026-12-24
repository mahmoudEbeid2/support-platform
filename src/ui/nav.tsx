"use client";

import { Activity, Building, CalendarClock, Circle, Clock, Globe, List, Menu, Settings, Shield, Users, X, type LucideIcon } from "lucide-react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useState, type ReactNode } from "react";
import { cn } from "./cn";
import { tabList, tabStyle } from "./tabs";

const icons: Record<string, LucideIcon> = { activity: Activity, calendar: CalendarClock, globe: Globe, building: Building, users: Users, shield: Shield, clock: Clock, list: List, settings: Settings };
type Item = { label: string; href: string; icon: string };

export function Sidebar({ title, groups, footer }: { title: string; groups: { label?: string; items: Item[] }[]; footer: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const Toggle = open ? X : Menu;
  return (
    <aside className="border-line bg-surface-1 max-md:border-b md:sticky md:top-0 md:flex md:h-dvh md:w-56 md:shrink-0 md:flex-col md:border-e">
      <div className="flex h-14 items-center justify-between px-4">
        <Link href="/" className="truncate font-semibold">{title}</Link>
        <button type="button" className="p-2 md:hidden" aria-label="Menu" aria-expanded={open} onClick={() => setOpen(!open)}>
          <Toggle size={18} />
        </button>
      </div>
      <div className={cn("flex-1 flex-col justify-between overflow-y-auto px-2 pb-4 md:flex", open ? "flex" : "hidden")}>
        <nav className="space-y-5">
          {groups.filter((g) => g.items.length).map((g, i) => (
            <div key={i}>
              {g.label && <p className="px-2 pb-1 text-xs font-medium text-muted">{g.label}</p>}
              {g.items.map((item) => {
                const Icon = icons[item.icon] ?? Circle;
                const active = path === item.href || path.startsWith(`${item.href}/`);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={active ? "page" : undefined}
                    onClick={() => setOpen(false)}
                    className={cn("flex items-center gap-2.5 rounded-control px-2 py-2 text-muted hover:text-fg", active && "bg-surface-3 font-medium text-fg")}
                  >
                    <Icon size={16} aria-hidden /> {item.label}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        {footer}
      </div>
    </aside>
  );
}

export function Tabs({ items }: { items: { label: string; href: string }[] }) {
  const path = usePathname();
  return (
    <nav className={cn(tabList, "mb-6")}>
      {items.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={path === t.href ? "page" : undefined}
          className={cn(tabStyle, path === t.href && "border-brand text-fg")}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  );
}
