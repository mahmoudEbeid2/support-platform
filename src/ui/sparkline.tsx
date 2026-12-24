"use client";

import { categoryColor, type Category } from "./charts";
import { Numbers } from "./kit";
import { Tooltip } from "./tooltip";

/** Fewer points than this don't show a direction. */
export const ENOUGH = 3;

/** A small line of real values, the oldest first. Null: nothing was measured, and the line breaks there. */
export function Sparkline({ values, category, range, lowest, highest }: {
  values: (number | null)[];
  category: Category;
  /** "Last 24 hours". */
  range: string;
  /** The smallest and largest value, written out. */
  lowest: string;
  highest: string;
}) {
  const known = values.filter((v) => v !== null);
  if (known.length < ENOUGH) {
    return (
      <div className="w-24 shrink-0 space-y-1 text-end">
        <div aria-hidden className="border-t border-off" />
        <p className="type-hint text-hint">Not enough data yet</p>
      </div>
    );
  }
  const [min, max] = [Math.min(...known), Math.max(...known)];
  const x = (i: number) => (i / (values.length - 1)) * 100;
  const y = (v: number) => (max === min ? 14 : 26 - ((v - min) / (max - min)) * 24);
  const path = values.map((v, i) => (v === null ? "" : `${i === 0 || values[i - 1] === null ? "M" : "L"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`)).join("");
  return (
    <Tooltip tap content={<><span className="block font-medium text-fg">{range}</span><Numbers>{`Lowest ${lowest}, highest ${highest}`}</Numbers></>}>
      <button type="button" aria-label={`${range}: lowest ${lowest}, highest ${highest}`} className="shrink-0 rounded-control">
        <svg aria-hidden viewBox="0 0 100 28" preserveAspectRatio="none" style={categoryColor(category)} className="h-7 w-24">
          <path d={path} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      </button>
    </Tooltip>
  );
}
