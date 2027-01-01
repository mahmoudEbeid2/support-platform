/** Matches one cron field: a star, a step, numbers, ranges and lists. */
function matches(field: string, value: number, min: number) {
  return field.split(",").some((part) => {
    const [range = "", step] = part.split("/");
    const [from = 0, to = from] = range === "*" ? [min, Infinity] : range.split("-").map(Number);
    return value >= from && value <= (step && range !== "*" && !range.includes("-") ? Infinity : to) && (value - from) % Number(step ?? 1) === 0;
  });
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/** The next start of a job after `now`, within the next days. Schedules run in the workspace's time zone. */
export function nextRun(cron: string, timeZone: string, now: Date, days = 8): Date | null {
  const [minute, hour, day, month, weekday] = cron.trim().split(/\s+/);
  if (!minute || !hour || !day || !month || !weekday) return null;
  const clock = new Intl.DateTimeFormat("en-US", { timeZone, hourCycle: "h23", weekday: "short", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
  const first = Math.floor(now.getTime() / 60_000) * 60_000 + 60_000;
  for (let t = first; t < first + days * 86_400_000; ) {
    const parts = Object.fromEntries(clock.formatToParts(t).map((p) => [p.type, p.value]));
    const at = Number(parts.minute);
    const onDay = matches(month, Number(parts.month), 1) && matches(day, Number(parts.day), 1) && matches(weekday, DAYS.indexOf(parts.weekday!), 0);
    if (onDay && matches(hour, Number(parts.hour), 0)) {
      if (matches(minute, at, 0)) return new Date(t);
      t += 60_000;
    } else {
      t += (60 - at) * 60_000; // Nothing in this hour.
    }
  }
  return null;
}

/** "Every 5 minutes", "Daily at 3:30 am". A schedule it can't say in words stays as it is. */
export function describeCron(cron: string) {
  const [minute = "", hour = "", ...rest] = cron.trim().split(/\s+/);
  const whole = /^\d+$/;
  if (rest.length !== 3 || rest[0] !== "*" || rest[1] !== "*") return cron;
  const weekday = rest[2]!;
  if (weekday === "*" && hour === "*") {
    if (minute === "*") return "Every minute";
    const every = minute.match(/^\*\/(\d+)$/)?.[1];
    if (every) return every === "1" ? "Every minute" : `Every ${every} minutes`;
    if (whole.test(minute)) return minute === "0" ? "Every hour" : `Every hour, ${minute} min past`;
  }
  if (!whole.test(minute) || !whole.test(hour) || !/^[*0-6]$/.test(weekday)) return cron;
  const time = `${Number(hour) % 12 || 12}:${minute.padStart(2, "0")} ${Number(hour) < 12 ? "am" : "pm"}`;
  return weekday === "*" ? `Daily at ${time}` : `Every ${["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][Number(weekday)]} at ${time}`;
}
