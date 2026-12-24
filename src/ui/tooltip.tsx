"use client";

import { Tooltip as T } from "radix-ui";
import { useState, type ReactNode } from "react";

/** The child must be able to take focus, so the keyboard reaches the tooltip too. Without `content` nothing shows. */
export function Tooltip({ content, side = "top", tap, open: always, children }: {
  content: ReactNode;
  side?: "top" | "right" | "bottom" | "left";
  /** Also opens on click, for something that does nothing else. Phones have no hover. */
  tap?: boolean;
  open?: true;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <T.Provider delayDuration={200}>
      <T.Root open={always ?? open} onOpenChange={setOpen}>
        <T.Trigger
          asChild
          onClick={tap ? (e) => {
            e.preventDefault(); // Radix closes on click otherwise.
            setOpen(true);
          } : undefined}
        >
          {children}
        </T.Trigger>
        {content && <T.Portal>
          <T.Content side={side} sideOffset={6} collisionPadding={8} className="type-hint z-50 max-w-72 rounded-control border border-line-strong bg-surface-2 px-2 py-1 text-fg-2">
            {content}
          </T.Content>
        </T.Portal>}
      </T.Root>
    </T.Provider>
  );
}
