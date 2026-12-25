"use client";

import { Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useState, useTransition } from "react";
import { withPassword } from "@/ui/confirm-password";
import { Button } from "@/ui/kit";
import { toast } from "@/ui/toast";
import { backupCodesAction, logCopyAction, revealAction, type Revealed } from "../actions";
import type { ItemRef } from "../items";
import { SHOWN_SECONDS } from "../constants";

const WHAT = { secret: "password", notes: "notes", backup_codes: "backup codes" } as const;

/** Closed until someone asks. It is fetched then, shown for a short time, and forgotten. */
export function Secret({ item, field, canOpen }: { item: ItemRef; field: "secret" | "notes" | "backup_codes"; canOpen: boolean }) {
  const [text, setText] = useState<string | null>(null);
  const [left, setLeft] = useState(0);
  const [pending, start] = useTransition();
  const what = WHAT[field];
  const shown = text !== null;
  useEffect(() => {
    if (!shown) return;
    const until = Date.now() + SHOWN_SECONDS * 1000;
    const timer = setInterval(() => {
      const seconds = Math.ceil((until - Date.now()) / 1000);
      setLeft(seconds);
      if (seconds <= 0) setText(null);
    }, 250);
    return () => clearInterval(timer);
  }, [shown]);

  const open = async () => {
    const result = (await withPassword(() => (field === "backup_codes" ? backupCodesAction(item.id) : revealAction(item, field)))) as Revealed | null;
    if (result?.text === undefined) toast.error(result?.error ?? "Something went wrong. Try again.");
    return result?.text ?? null;
  };
  const show = () => start(async () => {
    const opened = await open();
    setLeft(SHOWN_SECONDS);
    setText(opened);
  });
  const copy = () => start(async () => {
    const value = text ?? (await open());
    if (value === null) return;
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      toast.error("Your browser didn't allow copying. Press Reveal and copy it yourself.");
      return;
    }
    toast.success(`The ${what} ${field === "secret" ? "is" : "are"} copied.`);
    // The codes were written down when they were opened.
    if (field !== "backup_codes") await logCopyAction(item);
  });

  return (
    <div className="flex flex-wrap items-center gap-2">
      {field !== "secret" && shown
        ? <p dir="auto" className="w-full rounded-control border border-line bg-surface-2 p-3 break-words whitespace-pre-wrap text-fg">{text}</p>
        : <code className="num min-w-32 wrap-anywhere text-fg">{shown ? text : "••••••••••••"}</code>}
      {canOpen ? (
        <>
          {shown
            ? <Button variant="secondary" onClick={() => setText(null)}><EyeOff /> Hide <span className="num text-hint" aria-hidden>{left}</span></Button>
            : <Button variant="secondary" disabled={pending} onClick={show}><Eye /> {pending ? "Opening…" : "Reveal"}</Button>}
          <Button variant="secondary" disabled={pending} onClick={copy}><Copy /> Copy</Button>
        </>
      ) : <span className="type-hint text-hint">Only for the people it was given to</span>}
    </div>
  );
}
