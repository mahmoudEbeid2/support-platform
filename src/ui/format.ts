export const formatDate = (d: Date | string | null | undefined, timeZone: string, withTime = true) =>
  d
    ? new Intl.DateTimeFormat("en-GB", {
        timeZone, day: "2-digit", month: "short", year: "numeric",
        ...(withTime && { hour: "2-digit", minute: "2-digit" }),
      }).format(new Date(d))
    : "–";

export const formatDuration = (ms: number | null) =>
  ms === null ? "–" : ms < 1000 ? `${ms} ms` : ms < 60_000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms / 60_000)} min`;
