"use client";

import { useEffect, useRef, useState } from "react";
import type { FormState } from "@/core/actions";
import { Dialog } from "./dialog";
import { Button, Notice } from "./kit";
import { PasswordField } from "./password-field";

/** Set by the one prompt in the layout. */
let ask: (() => Promise<boolean>) | null = null;

/** Runs an action. When it needs the person's own password first, asks for it and runs the action again. */
export async function withPassword<T extends FormState>(action: () => Promise<T>): Promise<T | FormState> {
  const result = await action();
  if (!result?.confirm) return result;
  return (await ask?.()) ? action() : { error: "Nothing was changed: you didn't confirm your password." };
}

export function PasswordPrompt({ confirm }: { confirm: (password: string) => Promise<FormState> }) {
  const [open, setOpen] = useState(false);
  const [state, setState] = useState<{ error?: string; pending: boolean }>({ pending: false });
  const answer = useRef<((ok: boolean) => void) | null>(null);
  useEffect(() => {
    ask = () => new Promise((resolve) => {
      answer.current?.(false);
      answer.current = resolve;
      setState({ pending: false });
      setOpen(true);
    });
    return () => void (ask = null);
  }, []);
  const close = (ok: boolean) => {
    setOpen(false);
    answer.current?.(ok);
    answer.current = null;
  };
  return (
    <Dialog open={open} onOpenChange={(next) => !next && close(false)} title="Confirm it's you" description="Type your own password. We ask again after 10 minutes.">
      <form
        method="post"
        className="space-y-4"
        onSubmit={async (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (state.pending) return;
          const password = String(new FormData(e.currentTarget).get("own-password") ?? "");
          setState({ pending: true });
          const result = await confirm(password).catch((): FormState => ({ error: "Something went wrong. Try again." }));
          if (result?.error) setState({ error: result.error, pending: false });
          else close(true);
        }}
      >
        <PasswordField label="Your password" name="own-password" autoComplete="current-password" autoFocus required maxLength={200} />
        {state.error && <Notice tone="error">{state.error}</Notice>}
        <Button type="submit" disabled={state.pending}>{state.pending ? "Checking…" : "Confirm"}</Button>
      </form>
    </Dialog>
  );
}
