"use client";

import { Tabs as T } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "./cn";

/** Shared with the tabs that are links (`nav.tsx`). */
export const tabStyle = "type-label border-b-2 border-transparent pb-2 whitespace-nowrap text-muted hover:text-fg focus-visible:-outline-offset-2";
/** Scrolls sideways on a phone, without a scrollbar. */
export const tabList = "flex gap-6 overflow-x-auto overflow-y-hidden border-b border-line [scrollbar-width:none]";

/** Tabs inside one page. For tabs with their own URL, use `Tabs` from `nav.tsx`. */
export const TabPanels = ({ label, items }: { label: string; items: { key: string; label: string; content: ReactNode }[] }) => (
  <T.Root defaultValue={items[0]?.key}>
    <T.List aria-label={label} className={tabList}>
      {items.map((t) => (
        <T.Trigger key={t.key} value={t.key} className={cn(tabStyle, "data-[state=active]:border-brand data-[state=active]:text-fg")}>{t.label}</T.Trigger>
      ))}
    </T.List>
    {items.map((t) => <T.Content key={t.key} value={t.key} className="pt-4">{t.content}</T.Content>)}
  </T.Root>
);
