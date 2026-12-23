const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** "12 minutes", "1 hour 20 minutes", "3 days 4 hours". */
export function duration(ms: number) {
  const minutes = Math.max(0, Math.round(ms / 60_000));
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return plural(minutes, "minute");
  const [big, small] = minutes < 1440 ? [60, 1] : [1440, 60];
  const first = Math.floor(minutes / big);
  const rest = Math.floor((minutes % big) / small);
  const units = minutes < 1440 ? ["hour", "minute"] : ["day", "hour"];
  return plural(first, units[0]!) + (rest ? ` ${plural(rest, units[1]!)}` : "");
}
