"use client";

import { useSelectedLayoutSegment } from "next/navigation";
import { useLayoutEffect, useRef, type ReactNode } from "react";
import { cn } from "@/ui/cn";

/** The channels next to the open one, as high as the window. A phone shows one of the two. */
export function ChatFrame({ list, children }: { list: ReactNode; children: ReactNode }) {
  const chosen = useSelectedLayoutSegment() !== null;
  const box = useRef<HTMLDivElement>(null);
  // A warning above it takes some of the room.
  useLayoutEffect(() => {
    const el = box.current!;
    const fit = () => el.style.setProperty("--above", `${el.getBoundingClientRect().top + window.scrollY}px`);
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el.parentElement!);
    return () => watch.disconnect();
  }, []);
  return (
    <div ref={box} className="grid h-[calc(100dvh-var(--above,5rem)-1.5rem)] min-h-80 grid-rows-[minmax(0,1fr)] gap-4 lg:grid-cols-[19rem_minmax(0,1fr)] xl:grid-cols-[21rem_minmax(0,1fr)]">
      <div className={cn("min-h-0 min-w-0", chosen && "max-lg:hidden")}>{list}</div>
      <div className={cn("min-h-0 min-w-0", !chosen && "max-lg:hidden")}>{children}</div>
    </div>
  );
}
