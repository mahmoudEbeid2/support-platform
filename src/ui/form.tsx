"use client";

import { startTransition, useActionState, useRef, useState, useTransition, type ReactNode } from "react";
import type { FormState } from "@/core/actions";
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

/** A single-click action, with an optional confirmation. */
export function ActionButton({ action, children, confirm, variant = "outline", showOk }: {
  action: () => Promise<FormState>;
  children: ReactNode;
  confirm?: string;
  variant?: ButtonVariant;
  showOk?: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [pending, start] = useTransition();
  const [state, setState] = useState<FormState>(null);
  const run = () => {
    dialog.current?.close();
    start(async () => {
      const result = await action();
      startTransition(() => setState(result));
    });
  };
  return (
    <div className="inline-flex flex-col items-start gap-1">
      <Button variant={variant} disabled={pending} onClick={() => (confirm ? dialog.current?.showModal() : run())}>
        {pending ? "Working…" : children}
      </Button>
      {state?.error && <span role="alert" className="max-w-64 text-xs whitespace-normal text-danger">{state.error}</span>}
      {showOk && state?.ok && !pending && <span role="status" className="text-xs text-accent">{state.ok}</span>}
      {confirm && (
        <dialog ref={dialog} className="m-auto w-full max-w-sm rounded-lg border border-line bg-panel p-5 text-ink">
          <p className="whitespace-normal">{confirm}</p>
          <div className="mt-5 flex justify-end gap-2">
            <Button variant="outline" onClick={() => dialog.current?.close()}>Cancel</Button>
            <Button onClick={run}>{children}</Button>
          </div>
        </dialog>
      )}
    </div>
  );
}
