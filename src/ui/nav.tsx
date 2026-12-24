"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "./cn";
import { tabList, tabStyle } from "./tabs";

/** Tabs with their own address. */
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
