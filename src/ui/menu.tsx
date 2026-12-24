"use client";

import { Check, ChevronDown, type LucideIcon } from "lucide-react";
import { DropdownMenu as M, Popover as P, Select as S } from "radix-ui";
import type { ReactNode } from "react";
import { cn } from "./cn";
import { controlStyle } from "./kit";

const panel = "z-50 min-w-44 rounded-control border border-line-strong bg-surface-2 p-1";
const option = "flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 outline-none data-disabled:cursor-not-allowed data-disabled:opacity-50 data-highlighted:bg-surface-3";

export interface MenuItem {
  label: string;
  icon?: LucideIcon;
  onSelect: () => void;
  danger?: boolean;
  disabled?: boolean;
}

/** Groups are separated by a line. For something dangerous, open a `ConfirmDialog` from `onSelect`. */
export const DropdownMenu = ({ trigger, header, groups, align = "end", side = "bottom" }: { trigger: ReactNode; header?: ReactNode; groups: MenuItem[][]; align?: "start" | "end"; side?: "top" | "bottom" }) => (
  <M.Root>
    <M.Trigger asChild>{trigger}</M.Trigger>
    <M.Portal>
      <M.Content align={align} side={side} sideOffset={6} collisionPadding={8} className={cn(panel, "max-w-64")}>
        {header && <div className="mb-1 border-b border-line-strong px-2 pt-1 pb-2">{header}</div>}
        {groups.filter((g) => g.length).map((g, i) => (
          <M.Group key={i} className={cn(i > 0 && "mt-1 border-t border-line-strong pt-1")}>
            {g.map(({ label, icon: Icon, onSelect, danger, disabled }) => (
              <M.Item key={label} disabled={disabled} onSelect={onSelect} className={cn(option, danger ? "text-bad-text" : "text-fg-2 data-highlighted:text-fg")}>
                {Icon && <Icon size={16} aria-hidden />} {label}
              </M.Item>
            ))}
          </M.Group>
        ))}
      </M.Content>
    </M.Portal>
  </M.Root>
);

/** Things to turn on and off: the columns of a table. Stays open, so more than one can be changed. */
export const CheckMenu = ({ trigger, items }: { trigger: ReactNode; items: { label: string; checked: boolean; onChange: (checked: boolean) => void }[] }) => (
  <M.Root>
    <M.Trigger asChild>{trigger}</M.Trigger>
    <M.Portal>
      <M.Content align="end" sideOffset={6} collisionPadding={8} className={cn(panel, "max-w-64")}>
        {items.map(({ label, checked, onChange }) => (
          <M.CheckboxItem key={label} checked={checked} onCheckedChange={onChange} onSelect={(e) => e.preventDefault()} className={cn(option, "justify-between text-fg-2 data-highlighted:text-fg data-[state=checked]:text-fg")}>
            {label}
            <span className="flex size-3.5 items-center"><M.ItemIndicator><Check size={14} aria-hidden className="text-brand" /></M.ItemIndicator></span>
          </M.CheckboxItem>
        ))}
      </M.Content>
    </M.Portal>
  </M.Root>
);

/** A small box with controls in it, next to the button that opens it. */
export const Popover = ({ trigger, label, align = "start", className, children, ...state }: { trigger: ReactNode; label: string; align?: "start" | "end"; className?: string; open?: boolean; onOpenChange?: (open: boolean) => void; children: ReactNode }) => (
  <P.Root {...state}>
    <P.Trigger asChild>{trigger}</P.Trigger>
    <P.Portal>
      <P.Content aria-label={label} align={align} sideOffset={6} collisionPadding={8} className={cn(panel, "w-72 max-w-[calc(100vw-1rem)] p-4", className)}>{children}</P.Content>
    </P.Portal>
  </P.Root>
);

/** Radix keeps "" for "nothing chosen", and our filters use it for "all". */
const ALL = "__all";

export const SelectMenu = ({ label, options, value, defaultValue, onValueChange, name, className }: {
  /** For screen readers. */
  label: string;
  options: { value: string; label: string }[];
  value?: string;
  defaultValue?: string;
  onValueChange?: (value: string) => void;
  name?: string;
  className?: string;
}) => (
  <S.Root
    name={name}
    value={value === "" ? ALL : value}
    defaultValue={defaultValue === "" ? ALL : defaultValue}
    onValueChange={(v) => onValueChange?.(v === ALL ? "" : v)}
  >
    <S.Trigger aria-label={label} className={cn(controlStyle, "flex h-9 w-auto items-center justify-between gap-2", className)}>
      <S.Value />
      <S.Icon><ChevronDown size={16} aria-hidden className="text-muted" /></S.Icon>
    </S.Trigger>
    <S.Portal>
      <S.Content position="popper" sideOffset={6} collisionPadding={8} className={cn(panel, "max-h-80")}>
        <S.Viewport>
          {options.map((o) => (
            <S.Item key={o.value} value={o.value || ALL} className={cn(option, "justify-between text-fg-2 data-highlighted:text-fg data-[state=checked]:text-fg")}>
              <S.ItemText>{o.label}</S.ItemText>
              <S.ItemIndicator><Check size={14} aria-hidden className="text-brand" /></S.ItemIndicator>
            </S.Item>
          ))}
        </S.Viewport>
      </S.Content>
    </S.Portal>
  </S.Root>
);
