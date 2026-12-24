/** Uptime per day, from what is kept forever: incidents, job runs and the pauses in the activity log. */

export type DayStatus = "ok" | "warn" | "bad" | "off";
/** Milliseconds, from and to. */
export type Span = [from: number, to: number];

export const merge = (spans: Span[]): Span[] => {
  const out: Span[] = [];
  for (const [from, to] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out.at(-1);
    if (last && from <= last[1]) last[1] = Math.max(last[1], to);
    else if (to > from) out.push([from, to]);
  }
  return out;
};

/** What is left of `spans` without `holes`. Both merged. */
export const subtract = (spans: Span[], holes: Span[]): Span[] =>
  spans.flatMap(([from, to]) => {
    const left: Span[] = [];
    for (const [a, b] of holes) {
      if (b <= from || a >= to) continue;
      if (a > from) left.push([from, a]);
      from = b;
    }
    return from < to ? [...left, [from, to] satisfies Span] : left;
  });

const within = (spans: Span[], [from, to]: Span) => spans.reduce((sum, [a, b]) => sum + Math.max(0, Math.min(b, to) - Math.max(a, from)), 0);

/** Pauses from "pause" and "resume" entries, oldest first. A pause without an end goes on until `now`. */
export function pausedSpans(entries: { paused: boolean; at: number }[], now: number): Span[] {
  const out: Span[] = [];
  let since: number | null = null;
  for (const { paused, at } of entries) {
    if (paused) since ??= at;
    else if (since !== null) {
      out.push([since, at]);
      since = null;
    }
  }
  if (since !== null) out.push([since, now]);
  return merge(out);
}

export interface SiteHistory {
  createdAt: number;
  down: Span[];
  /** Other problems. */
  trouble: Span[];
  paused: Span[];
}

/**
 * One entry per day. A day without a single run of the checks, before the site
 * was added, or spent on pause has no data and doesn't count.
 */
export function siteDays(site: SiteHistory, days: Span[], hadChecks: (day: number) => boolean, now: number) {
  const paused = merge(site.paused);
  const down = subtract(merge(site.down), paused);
  const trouble = subtract(merge(site.trouble), paused);
  return days.map(([from, to], i): { status: DayStatus; watched: number; down: number } => {
    const day: Span = [Math.max(from, site.createdAt), Math.min(to, now)];
    const watched = day[1] > day[0] ? within(subtract([day], paused), day) : 0;
    if (!watched || !hadChecks(i)) return { status: "off", watched: 0, down: 0 };
    const downFor = within(down, day);
    return { status: downFor > 0 ? "bad" : within(trouble, day) > 0 ? "warn" : "ok", watched, down: downFor };
  });
}
