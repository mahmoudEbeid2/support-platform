"use client";

import { useId, useLayoutEffect, useRef, useState, type ComponentProps } from "react";
import { cn } from "@/ui/cn";
import { Avatar, Textarea } from "@/ui/kit";
import { plain } from "@/ui/plain";

const MOST = 6;

/** A text field that grows with its text and offers names after an "@". */
export function MessageField({ value, onValue, people, className, onKeyDown, ...p }: Omit<ComponentProps<"textarea">, "value" | "onChange"> & {
  value: string;
  onValue: (value: string) => void;
  people: { id: string; name: string }[];
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const list = useId();
  /** Where the "@" is that is being written now. */
  const [at, setAt] = useState<number | null>(null);
  const [caret, setCaret] = useState(0);
  const [active, setActive] = useState(0);
  const nextCaret = useRef<number | null>(null);

  useLayoutEffect(() => {
    const el = field.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight + 2, 400)}px`;
    if (nextCaret.current !== null) {
      el.setSelectionRange(nextCaret.current, nextCaret.current);
      nextCaret.current = null;
    }
  }, [value]);

  const word = at === null ? "" : plain(value.slice(at + 1, caret));
  const found = at === null ? [] : people.filter((x) => plain(x.name).split(/\s+/).some((part, i, all) => all.slice(i).join(" ").startsWith(word))).slice(0, MOST);
  const open = found.length > 0;
  const choose = (name: string) => {
    if (at === null) return;
    const before = `${value.slice(0, at)}@${name} `;
    nextCaret.current = before.length;
    onValue(before + value.slice(caret).replace(/^ /, ""));
    setAt(null);
    field.current?.focus();
  };
  /** Looks back from the cursor. A name can have a space in it. */
  const look = (el: HTMLTextAreaElement) => {
    const here = el.selectionStart;
    const m = el.value.slice(Math.max(0, here - 60), here).match(/(?:^|[\s(])@([^\s@]*(?: [^\s@]*)?)$/);
    setCaret(here);
    setAt(m && el.selectionEnd === here ? here - m[1]!.length - 1 : null);
    setActive(0);
  };

  return (
    <div className="relative">
      <Textarea
        dir="auto" rows={3} {...p} ref={field} value={value}
        onChange={(e) => {
          onValue(e.target.value);
          look(e.target);
        }}
        onClick={(e) => look(e.currentTarget)}
        onBlur={() => setAt(null)}
        onKeyDown={(e) => {
          if (open) {
            if (e.key === "ArrowDown" || e.key === "ArrowUp") {
              e.preventDefault();
              return setActive((active + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length);
            }
            if ((e.key === "Enter" && !e.ctrlKey && !e.metaKey) || e.key === "Tab") {
              e.preventDefault();
              return choose(found[active]!.name);
            }
            if (e.key === "Escape") {
              // Only the list closes, not the dialog around it.
              e.preventDefault();
              e.stopPropagation();
              return setAt(null);
            }
          }
          onKeyDown?.(e);
        }}
        role="combobox" aria-autocomplete="list" aria-expanded={open} aria-controls={open ? list : undefined} aria-activedescendant={open ? `${list}-${active}` : undefined}
        className={cn("resize-none", className)}
      />
      {open && (
        <ul id={list} role="listbox" aria-label="People" className="absolute inset-x-0 bottom-full z-20 mb-1 max-w-72 rounded-control border border-line-strong bg-surface-2 p-1">
          {found.map((x, i) => (
            <li
              key={x.id} id={`${list}-${i}`} role="option" aria-selected={i === active}
              // Before the field loses the focus.
              onPointerDown={(e) => {
                e.preventDefault();
                choose(x.name);
              }}
              onPointerMove={() => setActive(i)}
              className={cn("flex cursor-pointer items-center gap-2 rounded-control px-2 py-1 text-fg-2", i === active && "bg-surface-3 text-fg")}
            >
              <Avatar name={x.name} /> <span className="min-w-0 truncate">{x.name}</span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
