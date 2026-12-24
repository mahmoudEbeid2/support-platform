"use client";

import { X } from "lucide-react";
import { AlertDialog as A, Dialog as D } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { Button, type ButtonVariant } from "./kit";

const overlay = "fixed inset-0 z-40 bg-bg/80";
const box = "fixed inset-x-4 top-1/2 z-50 mx-auto max-h-[calc(100dvh-2rem)] -translate-y-1/2 overflow-y-auto rounded-card border border-line-strong bg-surface-1 p-6";

interface Controlled {
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
}

const Close = () => (
  <D.Close asChild>
    <Button variant="ghost" size="icon" aria-label="Close" className="absolute end-3 top-3"><X /></Button>
  </D.Close>
);

export const Dialog = ({ trigger, title, description, children, className, ...state }: Controlled & { trigger?: ReactNode; title: string; description?: string; children: ReactNode; className?: string }) => (
  <D.Root {...state}>
    {trigger && <D.Trigger asChild>{trigger}</D.Trigger>}
    <D.Portal>
      <D.Overlay className={overlay} />
      <D.Content className={cn(box, "max-w-md", className)} {...(!description && { "aria-describedby": undefined })}>
        <D.Title className="type-heading pe-10">{title}</D.Title>
        {description && <D.Description className="mt-1 text-muted">{description}</D.Description>}
        <div className="mt-4">{children}</div>
        <Close />
      </D.Content>
    </D.Portal>
  </D.Root>
);

/** A panel from the side: the menu on a phone. With `modal={false}` the page next to it still works, and only Esc or the X close it. */
export const Sheet = ({ trigger, title, side = "start", modal = true, className, returnFocus, children, ...state }: Controlled & {
  trigger?: ReactNode; title: ReactNode; side?: "start" | "end"; modal?: boolean; className?: string; children: ReactNode;
  /** Without a trigger: what gets the focus after it closes. */
  returnFocus?: () => HTMLElement | null;
}) => (
  <D.Root modal={modal} {...state}>
    {trigger && <D.Trigger asChild>{trigger}</D.Trigger>}
    <D.Portal>
      <D.Overlay className={overlay} />
      <D.Content
        aria-describedby={undefined}
        onInteractOutside={modal ? undefined : (e) => e.preventDefault()}
        onCloseAutoFocus={returnFocus && ((e) => {
          e.preventDefault();
          returnFocus()?.focus();
        })}
        // Radix skips links and would start on whatever button comes after the menu.
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          (e.currentTarget as HTMLElement).focus();
        }}
        className={cn("fixed inset-y-0 z-50 w-72 max-w-[85vw] overflow-y-auto border-line-strong bg-surface-1 p-4 outline-none", side === "start" ? "start-0 border-e" : "end-0 border-s", className)}
      >
        <D.Title asChild={typeof title !== "string"} className="type-heading mb-4 pe-10">{typeof title === "string" ? title : <div>{title}</div>}</D.Title>
        {children}
        <Close />
      </D.Content>
    </D.Portal>
  </D.Root>
);

/** Asks before something that is hard to undo. The focus starts on Cancel. */
export const ConfirmDialog = ({ trigger, title, children, confirm, variant = "primary", onConfirm, ...state }: Controlled & {
  trigger?: ReactNode;
  title: string;
  /** What will happen. */
  children: ReactNode;
  /** The word on the button. */
  confirm: ReactNode;
  variant?: ButtonVariant;
  onConfirm: () => void;
}) => (
  <A.Root {...state}>
    {trigger && <A.Trigger asChild>{trigger}</A.Trigger>}
    <A.Portal>
      <A.Overlay className={overlay} />
      <A.Content className={cn(box, "max-w-sm")}>
        <A.Title className="type-heading">{title}</A.Title>
        <A.Description className="mt-2 text-fg-2">{children}</A.Description>
        <div className="mt-6 flex flex-wrap justify-end gap-2">
          <A.Cancel asChild><Button variant="secondary">Cancel</Button></A.Cancel>
          <A.Action asChild><Button variant={variant} onClick={onConfirm}>{confirm}</Button></A.Action>
        </div>
      </A.Content>
    </A.Portal>
  </A.Root>
);
