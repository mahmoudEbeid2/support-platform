"use client";

import { useState, type KeyboardEvent, type PointerEvent } from "react";
import { cn } from "./cn";
import { Tooltip } from "./tooltip";

export type DayStatus = "ok" | "warn" | "bad" | "off";
export interface Day {
  /** Already written in the workspace's time zone: "24 Dec 2026". */
  date: string;
  status: DayStatus;
}

/** Trouble also changes the height, so it shows without the color. */
const DAYS: Record<DayStatus, { label: string; look: string }> = {
  ok: { label: "Online all day", look: "h-full bg-ok" },
  warn: { label: "Had problems", look: "h-3/4 bg-warn" },
  bad: { label: "Was down", look: "h-1/2 bg-bad" },
  off: { label: "No data", look: "h-1/4 bg-off" },
};
const statuses = Object.keys(DAYS) as DayStatus[];

/** One bar a day, the newest at the end. Hover, tap or the arrow keys show the day. Put one `UptimeLegend` near it. */
export function UptimeBar({ days, className }: { days: Day[]; className?: string }) {
  const [active, setActive] = useState<number | null>(null);
  const last = days.length - 1;
  const day = active === null ? undefined : days[active];
  const count = (s: DayStatus) => days.filter((d) => d.status === s).length;
  const words = (d: Day) => `${d.date}: ${DAYS[d.status].label.toLowerCase()}`;

  const point = (e: PointerEvent) => {
    const { left, width } = e.currentTarget.getBoundingClientRect();
    const at = Math.min(last, Math.max(0, Math.floor(((e.clientX - left) / width) * days.length)));
    setActive(getComputedStyle(e.currentTarget).direction === "rtl" ? last - at : at);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const now = active ?? last;
    const to = { ArrowLeft: now - 1, ArrowRight: now + 1, Home: 0, End: last }[e.key];
    if (e.key === "Escape") setActive(null);
    if (to === undefined) return;
    e.preventDefault();
    setActive(Math.min(last, Math.max(0, to)));
  };

  if (!days.length) return null;
  return (
    <div
      role="slider"
      tabIndex={0}
      aria-readonly
      aria-label={`Last ${days.length} days: ${statuses.filter(count).map((s) => `${count(s)} ${DAYS[s].label.toLowerCase()}`).join(", ")}`}
      aria-valuemin={1}
      aria-valuemax={days.length}
      aria-valuenow={(active ?? last) + 1}
      aria-valuetext={words(days[active ?? last]!)}
      onPointerMove={point}
      onPointerDown={point}
      onPointerLeave={(e) => e.pointerType === "mouse" && setActive(null)}
      onFocus={() => setActive((a) => a ?? last)}
      onBlur={() => setActive(null)}
      onKeyDown={onKeyDown}
      className={cn("relative flex h-6 min-w-40 items-end gap-px", className)}
    >
      {days.map((d, i) => (
        <div key={i} className={cn("flex-1 rounded-[1px]", DAYS[d.status].look, active !== null && active !== i && "opacity-60")} />
      ))}
      {/* One tooltip that moves, not one for each of the 90 days. */}
      {day && (
        <Tooltip key={active} open content={<><span className="num text-fg">{day.date}</span> · {DAYS[day.status].label}</>}>
          <span aria-hidden className="pointer-events-none absolute inset-y-0" style={{ insetInlineStart: `${((active! + 0.5) / days.length) * 100}%` }} />
        </Tooltip>
      )}
    </div>
  );
}

export const UptimeLegend = ({ className }: { className?: string }) => (
  <ul className={cn("type-hint flex flex-wrap gap-x-4 gap-y-1 text-muted", className)}>
    {statuses.map((s) => (
      <li key={s} className="flex items-center gap-1.5">
        <span aria-hidden className="flex h-3 w-1.5 items-end"><span className={cn("w-full rounded-[1px]", DAYS[s].look)} /></span>
        {DAYS[s].label}{s === "off" && ": the site wasn't checked that day"}
      </li>
    ))}
  </ul>
);
