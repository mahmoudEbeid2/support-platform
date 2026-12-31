"use client";

import { Command } from "cmdk";
import { Search, type LucideIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { Dialog as D } from "radix-ui";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import type { FormState } from "@/core/actions";
import { cn } from "./cn";
import { useAction } from "./form";
import { Button, buttonStyle } from "./kit";
import { plain } from "./plain";

export interface CommandGroup {
  label: string;
  items: { href: string; label: string; hint?: string; keywords?: string; icon?: LucideIcon; marks?: ReactNode; /** A button at the end of the line. How it went comes in a toast. */ action?: { label: string; run: () => Promise<FormState> } }[];
}

const matches = (_: string, search: string, words: string[] = []) => (plain(words.join(" ")).includes(plain(search.trim())) ? 1 : 0);

const never = () => () => {};
const isMac = () => /Mac|iPhone|iPad/.test(navigator.userAgent);

/** ⌘K or Ctrl+K: jump to a site or a page. */
export function CommandPalette({ groups, className }: { groups: CommandGroup[]; className?: string }) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const [pending, run] = useAction();
  const mac = useSyncExternalStore(never, isMac, () => false);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "k" || !(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      setOpen((o) => !o);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  return (
    <D.Root open={open} onOpenChange={setOpen}>
      <D.Trigger className={cn(buttonStyle({ variant: "secondary" }), "justify-start text-muted max-sm:w-9 max-sm:justify-center max-sm:px-0 sm:w-56", className)}>
        <Search aria-hidden /> <span className="max-sm:sr-only">Search</span>
        <kbd aria-hidden className="num type-hint ms-auto text-hint max-sm:hidden">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </D.Trigger>
      <D.Portal>
        <D.Overlay className="fixed inset-0 z-40 bg-bg/80" />
        <D.Content aria-describedby={undefined} className="fixed inset-x-4 top-[12vh] z-50 mx-auto max-w-lg overflow-hidden rounded-card border border-line-strong bg-surface-1">
          <D.Title className="sr-only">Search sites and pages</D.Title>
          <Command label="Search sites and pages" filter={matches}>
            <Command.Input placeholder="Search sites and pages" className="h-12 w-full border-b border-line-strong bg-transparent px-4 text-fg outline-none placeholder:text-hint" />
            <Command.List className="max-h-80 overflow-y-auto p-2">
              <Command.Empty className="px-2 py-6 text-center text-muted">Nothing found.</Command.Empty>
              {groups.filter((g) => g.items.length).map((g) => (
                <Command.Group key={g.label} heading={g.label} className="[&_[cmdk-group-heading]]:type-hint [&_[cmdk-group-heading]]:px-2 [&_[cmdk-group-heading]]:py-1 [&_[cmdk-group-heading]]:text-hint">
                  {g.items.map(({ href, label, hint, keywords, icon: Icon, marks, action }) => (
                    <Command.Item
                      key={`${href} ${label}`}
                      value={`${href} ${label}`}
                      keywords={[label, hint ?? "", keywords ?? ""]}
                      onSelect={() => {
                        setOpen(false);
                        router.push(href);
                      }}
                      className="flex cursor-pointer items-center gap-2 rounded-control px-2 py-2 text-fg-2 data-[selected=true]:bg-surface-3 data-[selected=true]:text-fg"
                    >
                      {Icon && <Icon size={16} aria-hidden className="text-muted" />} <span className="min-w-0 truncate">{label}</span> {marks}
                      {hint && <span className="type-hint ms-auto min-w-0 truncate text-hint">{hint}</span>}
                      {action && <Button variant="secondary" className="h-7 shrink-0" disabled={pending} onClick={(e) => { e.stopPropagation(); run(action.run); }}>{action.label}</Button>}
                    </Command.Item>
                  ))}
                </Command.Group>
              ))}
            </Command.List>
          </Command>
        </D.Content>
      </D.Portal>
    </D.Root>
  );
}
