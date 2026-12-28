"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef } from "react";
import { cn } from "./cn";
import { tabList, tabStyle } from "./tabs";

/** Tabs with their own address. */
export function Tabs({ items }: { items: { label: string; href: string; count?: number }[] }) {
  const path = usePathname();
  const nav = useRef<HTMLElement>(null);
  // On a phone the open tab can be outside of the row. Only the row moves, not the page.
  useEffect(() => {
    const row = nav.current;
    const open = row?.querySelector("[aria-current]")?.getBoundingClientRect();
    if (!row || !open) return;
    const { left, right } = row.getBoundingClientRect();
    if (open.right > right) row.scrollBy({ left: open.right - right });
    else if (open.left < left) row.scrollBy({ left: open.left - left });
  }, [path]);
  return (
    <nav ref={nav} className={cn(tabList, "mb-6")}>
      {items.map((t) => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={path === t.href ? "page" : undefined}
          className={cn(tabStyle, path === t.href && "border-brand text-fg")}
        >
          {t.label}{!!t.count && <span className="num type-hint ms-1.5 rounded-full bg-surface-3 px-1.5 text-fg-2">{t.count}</span>}
        </Link>
      ))}
    </nav>
  );
}
