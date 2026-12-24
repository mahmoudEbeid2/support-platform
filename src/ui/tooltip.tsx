"use client";

import { Tooltip as T } from "radix-ui";
import type { ReactNode } from "react";

/** The child must be able to take focus, so the keyboard reaches the tooltip too. */
export const Tooltip = ({ content, side = "top", children }: { content: ReactNode; side?: "top" | "right" | "bottom" | "left"; children: ReactNode }) => (
  <T.Provider delayDuration={200}>
    <T.Root>
      <T.Trigger asChild>{children}</T.Trigger>
      <T.Portal>
        <T.Content side={side} sideOffset={6} collisionPadding={8} className="type-hint z-50 max-w-72 rounded-control border border-line-strong bg-surface-2 px-2 py-1 text-fg-2">
          {content}
        </T.Content>
      </T.Portal>
    </T.Root>
  </T.Provider>
);
