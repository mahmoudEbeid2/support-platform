"use client";

import { useState } from "react";
import { LOAD_DAYS, LOAD_RANGES, type LoadRange, type LoadTimes } from "@/modules/monitoring/load-ranges";
import { slowest } from "@/modules/monitoring/slowest";
import { BarChart } from "@/ui/charts";
import { FilterChips } from "@/ui/filters";
import { formatSeconds } from "@/ui/format";
import { Numbers } from "@/ui/kit";

const RANGES = Object.keys(LOAD_RANGES) as LoadRange[];

export function LoadChart({ data, runs }: { data: Record<LoadRange, LoadTimes>; /** False: the site is paused or archived. */ runs: boolean }) {
  const [range, setRange] = useState<LoadRange>("day");
  const { bars, average } = data[range];
  const { words, bar, days } = LOAD_RANGES[range];
  const values = bars.map((b) => b.value);
  const max = Math.max(...values.map((v) => v ?? 0));
  return (
    <BarChart
      title="How fast does it load?"
      hint={<Numbers>{average === null ? `Average of every ${bar}` : `Average ${formatSeconds(average)}, slowest ${formatSeconds(max)}. One bar is ${bar}${days > LOAD_DAYS ? `. We keep load times for ${LOAD_DAYS} days` : ""}`}</Numbers>}
      category="speed" bars={bars} format={formatSeconds} highlight={slowest(values)}
      actions={<FilterChips label="Time" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: LOAD_RANGES[r].label }))} />}
      empty={runs ? `Nothing was measured in the ${words}.` : "Nothing was measured: the checks are off."}
      ticks={[0, 0.25, 0.5, 0.75, 1].map((part) => ({ at: bars.length * part, label: part === 1 ? "Now" : bars[bars.length * part]!.label.replace(range === "month" ? /, .*/ : /^$/, "") }))}
      alt={average === null ? "No load times" : `Load time in the ${words}, one bar for every ${bar}. The slowest was ${formatSeconds(max)} at ${bars[values.indexOf(max)]!.label}`}
    />
  );
}
