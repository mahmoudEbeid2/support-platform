"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
import { cn } from "./cn";
import { relativeTime } from "./format";
import { Numbers } from "./kit";
import { Tooltip } from "./tooltip";

const REDUCED = "(prefers-reduced-motion: reduce)";

/** Counts up once when the page loads. Later changes show at once. Screen readers only get the real number. */
export function CountUp({ value, decimals = 0 }: { value: number; decimals?: number }) {
  const [part, setPart] = useState(1);
  useEffect(() => {
    if (window.matchMedia(REDUCED).matches) return;
    const start = performance.now();
    let frame = requestAnimationFrame(function step(now) {
      const t = Math.min(1, Math.max(0, (now - start) / 700));
      setPart(1 - (1 - t) ** 3);
      if (t < 1) frame = requestAnimationFrame(step);
    });
    return () => {
      cancelAnimationFrame(frame);
      setPart(1);
    };
  }, []);
  const show = (n: number) => n.toLocaleString("en", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  return (
    <>
      <span aria-hidden>{show(value * part)}</span>
      <span className="sr-only">{show(value)}</span>
    </>
  );
}

const orbTone = (score: number) => (score >= 90 ? "ok" : score >= 70 ? "warn" : "bad");

/** The score out of 100. Hover or focus shows what it lost and why. */
export function HealthOrb({ score, breakdown }: { score: number; breakdown: { points: number; reason: string }[] }) {
  const tone = orbTone(score);
  return (
    <div className="relative mx-auto flex size-44 items-center justify-center">
      <div
        aria-hidden
        className="heartbeat absolute inset-3 rounded-full"
        style={{
          background: `radial-gradient(circle, color-mix(in srgb, var(--${tone}) 26%, var(--surface-1)), var(--${tone}-bg) 70%)`,
          boxShadow: `0 0 32px color-mix(in srgb, var(--${tone}) 28%, transparent), inset 0 0 0 1px var(--${tone}-border)`,
        }}
      />
      <Tooltip
        side="bottom"
        content={
          breakdown.length
            ? <ul className="space-y-1">{breakdown.map((b) => <li key={b.reason}><span className="num text-fg">−{b.points}</span> {b.reason}</li>)}</ul>
            : "Nothing is wrong now."
        }
      >
        <button type="button" className={cn("relative rounded-control p-2")}>
          <span className="type-display"><CountUp value={score} /></span>
          <span className="num text-muted">/100</span>
          <span className="sr-only"> overall health. Show what it lost.</span>
        </button>
      </Tooltip>
    </div>
  );
}

const subscribe = (tick: () => void) => {
  const timer = setInterval(tick, 30_000);
  return () => clearInterval(timer);
};
const minute = () => Math.floor(Date.now() / 30_000) * 30_000;

/** "12 min ago", with the exact date in the tooltip. Pass the date already written in the workspace's time zone. */
export function RelativeTime({ date, exact }: { date: Date | string; exact: string }) {
  // The server can't know when the page will be read, so it writes the exact date.
  const now = useSyncExternalStore(subscribe, minute, () => null);
  const iso = new Date(date).toISOString();
  return (
    <Tooltip content={exact}>
      <time tabIndex={0} dateTime={iso} className="whitespace-nowrap"><Numbers>{now === null ? exact : relativeTime(new Date(iso), new Date(Math.max(now, Date.parse(iso))))}</Numbers></time>
    </Tooltip>
  );
}
