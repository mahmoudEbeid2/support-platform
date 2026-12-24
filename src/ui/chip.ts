import { cn } from "./cn";

/** The look of a filter chip, for buttons and for links. */
export const chipStyle = (active: boolean) =>
  cn("type-label inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 whitespace-nowrap", active ? "border-brand bg-surface-2 text-fg" : "border-line-strong text-muted hover:bg-surface-3 hover:text-fg");
