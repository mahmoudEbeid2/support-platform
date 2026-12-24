export const formatDate = (d: Date | string | null | undefined, timeZone: string, withTime = true) =>
  d
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone, day: "2-digit", month: "short", year: "numeric",
        ...(withTime && { hour: "2-digit", minute: "2-digit" }),
      }).format(new Date(d))
    : "–";

export const formatDuration = (ms: number | null) =>
  ms === null ? "–" : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`;

/** Load times, always in seconds: "0.41 sec". */
export const formatSeconds = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(2)} sec`);

/** "12 min", "3 h", "5 days". */
export function shortDuration(ms: number) {
  const min = Math.floor(ms / 60_000);
  if (min < 1) return "under 1 min";
  if (min < 60) return `${min} min`;
  const hours = Math.floor(min / 60);
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return `${days} day${days === 1 ? "" : "s"}`;
}

/** "just now", "12 min ago", "3 h ago", "5 days ago". */
export function relativeTime(date: Date, now: Date) {
  const ms = now.getTime() - date.getTime();
  return ms < 60_000 ? "just now" : `${shortDuration(ms)} ago`;
}

/** "monitoring.site_down" is "Site down". */
export const eventName = (type: string) => type.slice(type.indexOf(".") + 1).replace(/[._]/g, " ").replace(/^./, (c) => c.toUpperCase());
