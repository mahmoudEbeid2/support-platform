"use client";

import { startTransition, useActionState, useRef, useState, useTransition, type ReactNode } from "react";
import type { FormState } from "@/core/actions";
import { ConfirmDialog } from "./dialog";
import { Button, Notice, type ButtonVariant } from "./kit";

/** A form on a server action. Keeps what was typed when the action returns an error. */
export function ActionForm({ action, submit, pendingLabel = "Saving…", children, className = "space-y-4", clearOnSuccess, footer }: {
  action: (state: FormState, fd: FormData) => Promise<FormState>;
  submit: string;
  pendingLabel?: string;
  children?: ReactNode;
  className?: string;
  clearOnSuccess?: boolean;
  footer?: ReactNode;
}) {
  const form = useRef<HTMLFormElement>(null);
  const [state, dispatch, pending] = useActionState(async (prev: FormState, fd: FormData) => {
    const next = await action(prev, fd);
    if (clearOnSuccess && next?.ok) form.current?.reset();
    return next;
  }, null);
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
      {state?.error && <Notice tone="error">{state.error}</Notice>}
      {state?.ok && !pending && <Notice tone="ok">{state.ok}</Notice>}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending}>{pending ? pendingLabel : submit}</Button>
        {footer}
      </div>
    </form>
  );
}

/** A single-click action. A dangerous one always asks first. */
export function ActionButton({ action, children, confirm, variant = "secondary", showOk }: {
  action: () => Promise<FormState>;
  children: ReactNode;
  showOk?: boolean;
} & ({ variant?: Exclude<ButtonVariant, "danger">; confirm?: string } | { variant: "danger"; confirm: string })) {
  const [pending, start] = useTransition();
  const [state, setState] = useState<FormState>(null);
  const run = () =>
    start(async () => {
      const result = await action();
      startTransition(() => setState(result));
    });
  const button = <Button variant={variant} disabled={pending} onClick={confirm ? undefined : run}>{pending ? "Working…" : children}</Button>;
  return (
    <div className="inline-flex flex-col items-start gap-1">
      {confirm ? (
        <ConfirmDialog trigger={button} title={typeof children === "string" ? children : "Are you sure?"} confirm={children} variant={variant === "danger" ? "danger" : "primary"} onConfirm={run}>
          {confirm}
        </ConfirmDialog>
      ) : button}
      {state?.error && <span role="alert" className="type-hint max-w-64 whitespace-normal text-bad-text">{state.error}</span>}
      {showOk && state?.ok && !pending && <span role="status" className="type-hint text-ok-text">{state.ok}</span>}
    </div>
  );
}
