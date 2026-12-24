"use client";

import { Eye, EyeOff } from "lucide-react";
import { useId, useState, type ComponentProps, type ReactNode } from "react";
import { Button, Input } from "./kit";

/** A password with a button to look at it. `action` goes next to the label. */
export function PasswordField({ label, hint, action, ...p }: { label: string; hint?: ReactNode; action?: ReactNode } & Omit<ComponentProps<"input">, "type" | "id">) {
  const id = useId();
  const [shown, setShown] = useState(false);
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-3">
        <label htmlFor={id} className="type-label text-fg-2">{label}</label>
        {action}
      </div>
      <div className="relative">
        <Input {...p} id={id} type={shown ? "text" : "password"} aria-describedby={hint ? `${id}-hint` : undefined} spellCheck={false} autoCapitalize="none" className="pe-10" />
        <Button variant="ghost" size="icon" aria-label="Show password" aria-pressed={shown} aria-controls={id} onClick={() => setShown(!shown)} className="absolute end-1 top-1 size-7">{shown ? <EyeOff /> : <Eye />}</Button>
      </div>
      {hint && <p id={`${id}-hint`} className="type-hint text-hint">{hint}</p>}
    </div>
  );
}
