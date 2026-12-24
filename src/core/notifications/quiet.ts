/** Minutes since midnight there. */
function localMinutes(at: Date, timezone: string) {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  return get("hour") * 60 + get("minute");
}
const minutesOf = (time: string) => Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** When the quiet hours that are on now end. Null: it isn't quiet now. */
export function quietUntil(now: Date, timezone: string, from: string, to: string): Date | null {
  if (!from || !to || from === to) return null;
  const [a, b, m] = [minutesOf(from), minutesOf(to), localMinutes(now, timezone)];
  if (!(a < b ? m >= a && m < b : m >= a || m < b)) return null;
  const end = new Date(Math.floor(now.getTime() / 60_000) * 60_000 + ((b - m + 1440) % 1440) * 60_000);
  // The clock may have changed in between.
  const off = ((b - localMinutes(end, timezone) + 720 + 1440) % 1440) - 720;
  return new Date(end.getTime() + off * 60_000);
}
