"use client";

import { useEffect } from "react";
import { markSubjectReadAction } from "@/core/inbox/actions";

/** Someone who looks at a ticket has seen the news about it. A hidden tab doesn't count. */
export function MarkRead({ ticketId, unread }: { ticketId: string; unread: number }) {
  useEffect(() => {
    if (!unread) return;
    const read = () => {
      if (document.visibilityState !== "visible") return;
      document.removeEventListener("visibilitychange", read);
      void markSubjectReadAction(ticketId);
    };
    document.addEventListener("visibilitychange", read);
    read();
    return () => document.removeEventListener("visibilitychange", read);
  }, [ticketId, unread]);
  return null;
}
