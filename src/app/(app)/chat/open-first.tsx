"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { Skeleton } from "@/ui/kit";

/** Tailwind's `lg`, like the frame around it. */
const ROOM = "(min-width: 64rem)";

export function OpenFirst({ href }: { href: string }) {
  const router = useRouter();
  useEffect(() => {
    if (window.matchMedia(ROOM).matches) router.replace(href);
  }, [router, href]);
  return <Skeleton className="h-full rounded-card" />;
}
