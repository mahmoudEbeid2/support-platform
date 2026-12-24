"use client";

import { X } from "lucide-react";
import { useId, useState } from "react";
import { MAX_LABEL, MAX_LABELS } from "@/modules/tickets/constants";
import { Input } from "@/ui/kit";

/** Labels as chips. Enter or a comma adds one, and the ones that are used already are suggested. */
export function LabelInput({ value, onChange, options, disabled }: { value: string[]; onChange: (labels: string[]) => void; options: string[]; disabled?: boolean }) {
  const [text, setText] = useState("");
  const list = useId();
  const has = (label: string) => value.some((v) => v.toLowerCase() === label.toLowerCase());
  const add = (raw: string) => {
    const label = raw.replaceAll(",", " ").replace(/\s+/g, " ").trim();
    setText("");
    if (label && !has(label)) onChange([...value, label]);
  };
  return (
    <div className="space-y-2">
      {value.length > 0 && (
        <ul className="flex flex-wrap gap-1.5">
          {value.map((l) => (
            <li key={l}><button type="button" disabled={disabled} onClick={() => onChange(value.filter((v) => v !== l))} aria-label={`Remove the label ${l}`} className="type-hint inline-flex min-h-6 items-center gap-1 rounded-full border border-line-strong bg-surface-2 px-2 text-start wrap-anywhere text-fg-2 hover:bg-surface-3"><bdi>{l}</bdi> <X size={12} aria-hidden className="shrink-0 text-muted" /></button></li>
          ))}
        </ul>
      )}
      {value.length < MAX_LABELS && (
        <>
          <Input
            aria-label="Add a label" placeholder="Add a label" dir="auto" list={list} value={text} maxLength={MAX_LABEL} disabled={disabled}
            onChange={(e) => {
              const next = e.target.value;
              // Chosen from the list, which is not typing.
              const chosen = (e.nativeEvent as InputEvent).inputType !== "insertText" && options.includes(next);
              if (chosen || next.endsWith(",")) add(next);
              else setText(next);
            }}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              e.preventDefault();
              add(text);
            }}
            onBlur={() => add(text)}
          />
          <datalist id={list}>{options.filter((o) => !has(o)).map((o) => <option key={o} value={o} />)}</datalist>
        </>
      )}
    </div>
  );
}
