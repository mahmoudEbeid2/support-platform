"use client";

import { startTransition, useActionState, useRef, useState, useTransition, type ReactNode } from "react";
import type { FormState } from "@/core/actions";
import { withPassword } from "./confirm-password";
import { ConfirmDialog, Dialog } from "./dialog";
import { Button, Notice, type ButtonVariant } from "./kit";
import { toast } from "./toast";

/** A form on a server action. Keeps what was typed when the action returns an error. */
export function ActionForm({ action, submit, pendingLabel = "Saving…", children, className = "space-y-4", clearOnSuccess, onDone, footer, variant, stacked, about }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  submit: string;
  pendingLabel?: string;
  children?: ReactNode;
  className?: string;
  clearOnSuccess?: boolean;
  /** Instead of the message in the form. */
  onDone?: (message: string) => void;
  footer?: ReactNode;
  /** Of the submit button. Secondary when something else on the page matters more. */
  variant?: ButtonVariant;
  /** For a small page of its own: a wide button, with the answer under it. */
  stacked?: boolean;
  /** What the form is about now. An answer about something else is not shown any more. */
  about?: string;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [last, dispatch, pending] = useActionState(async (prev: { state: FormState; about: string | undefined }, fd: FormData) => {
    const next = await withPassword(() => action(prev.state, fd));
    if (clearOnSuccess && next?.ok) form.current?.reset();
    if (next?.ok) onDone?.(next.ok);
    return { state: next, about };
  }, { state: null, about });
  const state = last.about === about ? last.state : null;
  const answer = (
    <>
      {state?.error && <Notice tone="error">{state.error}</Notice>}
      {state?.ok && !pending && !onDone && <Notice tone="ok">{state.ok}</Notice>}
    </>
  );
  return (
    <form
      ref={form}
      // POST before hydration too, so a password can never end up in the URL.
      method="post"
      className={className}
      onSubmit={(e) => {
        e.preventDefault();
        if (pending) return;
        const fd = new FormData(e.currentTarget);
        startTransition(() => dispatch(fd));
      }}
    >
      {children}
      {!stacked && answer}
      <div className={stacked ? "grid gap-4 text-center" : "flex flex-wrap items-center gap-3"}>
        <Button type="submit" variant={variant} disabled={pending} className={stacked ? "w-full" : undefined}>{pending ? pendingLabel : submit}</Button>
        {stacked && (state?.error || (state?.ok && !pending)) && <div className="text-start">{answer}</div>}
        {footer && <div>{footer}</div>}
      </div>
    </form>
  );
}

/** A form that stays on the page: it says "Saved" in a toast. */
export const SettingsForm = (p: Omit<Parameters<typeof ActionForm>[0], "onDone">) => <ActionForm {...p} onDone={(message) => toast.success(message)} />;

/** A button that opens a short form. It closes when the action worked. */
export function FormDialog({ label, icon, compact, variant = "secondary", title, description, action, submit, done, children }: {
  /** The word on the button that opens it. */
  label: string;
  icon?: ReactNode;
  /** Only the icon, next to the value it changes. The label is for screen readers. */
  compact?: boolean;
  variant?: ButtonVariant;
  title: string;
  description?: string;
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  submit: string;
  /** For the toast. Without it, the answer of the action. */
  done?: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Dialog open={open} onOpenChange={setOpen} title={title} description={description} trigger={compact ? <Button variant="ghost" size="icon" aria-label={label} title={label} className="size-7">{icon}</Button> : <Button variant={variant}>{icon} {label}</Button>}>
      <ActionForm
        action={action}
        submit={submit}
        onDone={(message) => {
          setOpen(false);
          toast.success(done ?? message);
        }}
      >
        {children}
      </ActionForm>
    </Dialog>
  );
}

/** Runs an action and tells how it went in a toast. */
export function useAction() {
  const [pending, start] = useTransition();
  const run = (action: () => Promise<FormState>, done?: string) =>
    start(async () => {
      const result = await withPassword(action);
      if (result?.error) toast.error(result.error);
      else if (result?.ok) toast.success(done ?? result.ok);
    });
  return [pending, run] as const;
}

/** A single-click action. A dangerous one always asks first. */
export function ActionButton({ action, children, confirm, title, variant = "secondary", done, className }: {
  action: () => Promise<FormState>;
  children: ReactNode;
  /** The question, when the button has more than a word on it. */
  title?: string;
  /** For the toast. Without it, the answer of the action. */
  done?: string;
  className?: string;
} & ({ variant?: Exclude<ButtonVariant, "danger">; confirm?: string } | { variant: "danger"; confirm: string })) {
  const [pending, run] = useAction();
  const start = () => run(action, done);
  const button = <Button variant={variant} className={className} disabled={pending} onClick={confirm ? undefined : start}>{pending ? "Working…" : children}</Button>;
  return confirm ? (
    <ConfirmDialog trigger={button} title={title ?? (typeof children === "string" ? children : "Are you sure?")} confirm={children} variant={variant === "danger" ? "danger" : "primary"} onConfirm={start}>
      {confirm}
    </ConfirmDialog>
  ) : button;
}
