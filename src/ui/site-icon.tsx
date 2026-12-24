"use client";

import { useState } from "react";
import { cn } from "./cn";
import { initials } from "./kit";

/** The site's own icon, asked for at the site itself. Its initials until it comes, and when there is none. */
export function SiteIcon({ name, url, size = "md" }: { name: string; url: string; size?: "md" | "lg" }) {
  const [shown, setShown] = useState<string | null>(null);
  const src = new URL("/favicon.ico", url).href;
  return (
    <span aria-hidden className={cn("type-hint relative flex shrink-0 items-center justify-center overflow-hidden rounded-control border border-line-strong bg-surface-2 font-medium text-fg-2", size === "lg" ? "size-10" : "size-8")}>
      {shown !== src && initials(name)}
      {/* eslint-disable-next-line @next/next/no-img-element -- from any domain, and too small to optimize */}
      <img
        key={src} src={src} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer"
        // It can be there before the page listens.
        ref={(img) => { if (img?.complete && img.naturalWidth > 0) setShown(src); }}
        onLoad={(e) => e.currentTarget.naturalWidth > 0 && setShown(src)}
        className={cn("absolute size-5 object-contain", shown !== src && "opacity-0", size === "lg" && "size-6")}
      />
    </span>
  );
}
