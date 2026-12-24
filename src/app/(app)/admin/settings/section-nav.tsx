"use client";

import { useEffect, useState } from "react";
import { cn } from "@/ui/cn";

/** Jumps to a part of the page, and marks the part that is on the screen. On a phone it is a row that scrolls. */
export function SectionNav({ items }: { items: { id: string; label: string }[] }) {
  const [active, setActive] = useState(items[0]?.id);
  useEffect(() => {
    const update = () => {
      const tops = items.map((i) => ({ id: i.id, top: document.getElementById(i.id)?.getBoundingClientRect().top ?? Infinity }));
      const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2 && window.scrollY > 0;
      setActive((atEnd ? tops.at(-1) : (tops.filter((t) => t.top <= 160).at(-1) ?? tops[0]))?.id);
    };
    window.addEventListener("scroll", update, { passive: true });
    return () => window.removeEventListener("scroll", update);
  }, [items]);
  return (
    <nav aria-label="Settings" className="flex gap-1 overflow-x-auto [scrollbar-width:none] lg:sticky lg:top-20 lg:flex-col">
      {items.map((i) => (
        <a key={i.id} href={`#${i.id}`} aria-current={active === i.id ? "true" : undefined} className={cn("type-label rounded-control px-3 py-2 whitespace-nowrap text-muted hover:bg-surface-3 hover:text-fg focus-visible:-outline-offset-2", active === i.id && "bg-surface-3 text-fg")}>
          {i.label}
        </a>
      ))}
    </nav>
  );
}
