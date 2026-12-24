"use client";

import { useState } from "react";
import { cn } from "./cn";
import { initials } from "./kit";

/** The site's own icon, from our copy of it. Its initials until it comes, and when there is none. */
export function SiteIcon({ name, src, size = "md" }: { name: string; src: string | null; size?: "md" | "lg" }) {
  const [shown, setShown] = useState<string | null>(null);
  return (
    <span aria-hidden className={cn("type-hint relative flex shrink-0 items-center justify-center overflow-hidden rounded-control border border-line-strong bg-surface-2 font-medium text-fg-2", size === "lg" ? "size-10" : "size-8")}>
      {(!src || shown !== src) && initials(name)}
      {src && (
        // eslint-disable-next-line @next/next/no-img-element -- behind the login, and too small to optimize
        <img
          key={src} src={src} alt="" loading="lazy" decoding="async"
          // It can be there before the page listens.
          ref={(img) => { if (img?.complete && img.naturalWidth > 0) setShown(src); }}
          onLoad={(e) => e.currentTarget.naturalWidth > 0 && setShown(src)}
          className={cn("absolute size-5 object-contain", shown !== src && "opacity-0", size === "lg" && "size-6")}
        />
      )}
    </span>
  );
}
