"use client";

import { useEffect, useState, useSyncExternalStore } from "react";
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

/** The score out of 100, in the color of its level. Hover, focus or tap shows what lowered it. */
export function HealthOrb({ score, breakdown }: { score: number; breakdown: { points: number; reason: string; detail?: string }[] }) {
  const tone = orbTone(score);
  return (
    <Tooltip
      tap
      side="bottom"
      content={
        breakdown.length ? (
          <>
            <p className="mb-1 font-medium text-fg">What lowered it</p>
            <ul className="space-y-1">{breakdown.map((b) => <li key={b.reason} className="flex gap-2"><span className="num w-8 shrink-0 text-end text-fg">−{b.points}</span><span><span className="block text-fg"><Numbers>{b.reason}</Numbers></span>{b.detail && <Numbers>{b.detail}</Numbers>}</span></li>)}</ul>
          </>
        ) : "Nothing lowers it now."
      }
    >
      <button type="button" className="relative mx-auto my-2 flex size-38 items-center justify-center rounded-full">
        <span
          aria-hidden
          className="heartbeat absolute inset-0 rounded-full"
          style={{
            background: `radial-gradient(circle, color-mix(in srgb, var(--${tone}) 26%, var(--surface-1)), var(--${tone}-bg) 70%)`,
            boxShadow: `0 0 32px color-mix(in srgb, var(--${tone}) 28%, transparent), inset 0 0 0 1px var(--${tone}-border)`,
          }}
        />
        <span className="relative" style={{ color: `var(--${tone}-text)` }}><span className="type-display"><CountUp value={score} /></span><span className="num">/100</span></span>
        <span className="sr-only"> overall health. Show what lowered it.</span>
      </button>
    </Tooltip>
  );
}

const subscribe = (tick: () => void) => {
  const timer = setInterval(tick, 30_000);
  return () => clearInterval(timer);
};
const minute = () => Math.floor(Date.now() / 30_000) * 30_000;

/** Only the words, for a row that is a link itself. */
export function Ago({ date, exact }: { date: Date | string; exact: string }) {
  const now = useSyncExternalStore(subscribe, minute, () => null);
  const at = new Date(date);
  return <time dateTime={at.toISOString()} className="whitespace-nowrap"><Numbers>{now === null ? exact : relativeTime(at, new Date(Math.max(now, at.getTime())))}</Numbers></time>;
}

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
