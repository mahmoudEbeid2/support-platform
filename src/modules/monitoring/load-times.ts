import { authorize, type CurrentUser } from "@/core/permissions/can";
import { LOAD_RANGES, type LoadRange, type LoadTimes } from "./load-ranges";
import { average, DAY, recentLoad } from "./queries";

/** Load times of one site for each range of the chart, up to now. */
export async function getLoadTimes(user: CurrentUser, siteId: string, now = new Date()) {
  authorize(user, "monitoring.read", { siteId });
  const { timezone: timeZone } = user.workspace;
  const time = { hour: "2-digit", minute: "2-digit" } as const;
  const format = {
    day: new Intl.DateTimeFormat("en-GB", { timeZone, ...time }),
    week: new Intl.DateTimeFormat("en-GB", { timeZone, weekday: "short", ...time }),
    month: new Intl.DateTimeFormat("en-GB", { timeZone, day: "numeric", month: "short", ...time }),
  };
  const read = async (key: LoadRange): Promise<LoadTimes> => {
    const { days, minutes } = LOAD_RANGES[key];
    const rows = await recentLoad([siteId], now, minutes, days * DAY);
    const count = (days * 24 * 60) / minutes;
    return {
      average: average(rows),
      bars: Array.from({ length: count }, (_, i) => ({ label: format[key].format(now.getTime() - (count - i) * minutes * 60_000), value: average(rows.filter((r) => r.ago === count - 1 - i)) })),
    };
  };
  const [day, week, month] = await Promise.all([read("day"), read("week"), read("month")]);
  return { day, week, month };
}
