"use client";

import { usePathname } from "next/navigation";
import { useEffect } from "react";
import { FLASH } from "@/core/flash";
import { toast } from "./toast";

/** Shows what an action said before it opened this page. */
export function FlashToast() {
  const path = usePathname();
  useEffect(() => {
    const found = document.cookie.split("; ").find((c) => c.startsWith(`${FLASH}=`));
    if (!found) return;
    document.cookie = `${FLASH}=; max-age=0; path=/`;
    toast.success(decodeURIComponent(found.slice(FLASH.length + 1)));
  }, [path]);
  return null;
}
