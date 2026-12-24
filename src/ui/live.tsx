"use client";

import { CirclePause, CircleX, Radio } from "lucide-react";
import { useEffect, useState } from "react";
import type { LiveStatus } from "@/core/jobs/service";
import { cn } from "./cn";
import { Tooltip } from "./tooltip";

/** `nextIn` counts from the moment the answer arrived, so a wrong clock on this computer doesn't matter. */
const withDeadline = (status: LiveStatus | null) => status && { ...status, at: status.nextIn === null ? null : Date.now() + status.nextIn };

const countdown = (ms: number) => {
  const s = Math.ceil(ms / 1000);
  return s >= 3600 ? `${Math.floor(s / 3600)} h ${Math.floor((s % 3600) / 60)} min` : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

/** "Live · next check in 2:41". Asks again every minute and when the countdown ends. */
export function LiveBadge({ initial }: { initial: LiveStatus | null }) {
  const [status, setStatus] = useState(() => withDeadline(initial));
  // Null on the server and in the first render: the two clocks never agree.
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);

  const over = !!status?.at && now !== null && now >= status.at;
  useEffect(() => {
    const ask = async () => {
      if (document.hidden) return;
      const res = await fetch("/api/live").catch(() => null);
      if (res?.ok) setStatus(withDeadline(await res.json()));
    };
    const soon = over ? setTimeout(ask, 1500) : undefined;
    const timer = setInterval(ask, 60_000);
    document.addEventListener("visibilitychange", ask);
    return () => {
      clearTimeout(soon);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", ask);
    };
  }, [over]);

  if (!status) return null;
  const { running, at } = status;
  const [Icon, color, word, hint] = !running
    ? [CircleX, "text-bad-text", "Checks stopped", "The worker is not running, so nothing is being checked."]
    : at === null
      ? [CirclePause, "text-muted", "Checks paused", "Every check is paused on the Jobs page."]
      : [Radio, "text-ok-text", "Live", "Sites are being checked automatically."];
  return (
    <Tooltip tap side="bottom" content={hint}>
      <button type="button" className="type-hint flex h-9 shrink-0 items-center gap-1.5 rounded-control px-1 whitespace-nowrap text-muted">
        <Icon size={14} aria-hidden className={color} />
        <span className={cn("font-medium", color)}>{word}</span>
        {running && at !== null && now !== null && (
          <span className="max-lg:hidden">· {over ? "checking now" : <>next check in <span className="num text-fg-2">{countdown(at - now)}</span></>}</span>
        )}
      </button>
    </Tooltip>
  );
}
