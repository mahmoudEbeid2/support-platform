"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { cn } from "@/ui/cn";

/** A part of this page, or with `href` another settings page. */
export interface Section { id: string; label: string; href?: string }

/** Jumps to a part of the page, and marks the part that is on the screen. On a phone it is a row that scrolls. */
export function SectionNav({ items, here }: { items: Section[]; here: string }) {
  const [active, setActive] = useState((items.find((i) => i.href === here) ?? items.find((i) => !i.href))?.id);
  useEffect(() => {
    const parts = items.filter((i) => !i.href);
    if (!parts.length) return;
    const update = () => {
      const tops = parts.map((i) => ({ id: i.id, top: document.getElementById(i.id)?.getBoundingClientRect().top ?? Infinity }));
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2 && window.scrollY > 0;
      setActive((atEnd ? tops.at(-1) : (tops.filter((t) => t.top <= 160).at(-1) ?? tops[0]))?.id);
    };
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [items]);
  const look = (id: string) => cn("type-label rounded-control px-3 py-2 whitespace-nowrap text-muted hover:bg-surface-3 hover:text-fg focus-visible:-outline-offset-2", active === id && "bg-surface-3 text-fg");
  return (
    <nav aria-label="Settings" className="flex gap-1 overflow-x-auto [scrollbar-width:none] lg:sticky lg:top-20 lg:flex-col">
      {items.map((i) => i.href
        ? <Link key={i.id} href={i.href} aria-current={active === i.id ? "page" : undefined} className={look(i.id)}>{i.label}</Link>
        : <a key={i.id} href={`#${i.id}`} aria-current={active === i.id ? "true" : undefined} className={look(i.id)}>{i.label}</a>)}
    </nav>
  );
}
