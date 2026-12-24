// Pure data: the browser uses it too.

/** The single results are kept this long. The incidents and the days are kept forever. */
export const LOAD_DAYS = 14;

/** `minutes` is one bar. */
export const LOAD_RANGES = {
  day: { label: "24 h", days: 1, minutes: 30, words: "last 24 hours", bar: "30 minutes" },
  week: { label: "7 d", days: 7, minutes: 120, words: "last 7 days", bar: "2 hours" },
  month: { label: "30 d", days: 30, minutes: 720, words: "last 30 days", bar: "12 hours" },
} as const;
export type LoadRange = keyof typeof LOAD_RANGES;

export interface LoadTimes {
  average: number | null;
  /** The oldest first. Null: nothing was measured. */
  bars: { label: string; value: number | null }[];
}
