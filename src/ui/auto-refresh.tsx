"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** Reloads the server data of the page while its tab is visible. Forms keep what was typed. */
export function AutoRefresh({ seconds }: { seconds: number }) {
  const router = useRouter();
  useEffect(() => {
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") router.refresh();
    }, seconds * 1000);
    return () => clearInterval(timer);
  }, [router, seconds]);
  return null;
}
