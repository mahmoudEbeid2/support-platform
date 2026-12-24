import { WORK_LABELS, type WorkType } from "./constants";

const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
/** Days between two dates written as "2026-12-31". */
export const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** Calendar months, so "3 months" is right for a reminder too. */
export function monthsBetween(from: string, to: string) {
  const [a, b] = [new Date(from), new Date(to)];
  return (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth() - (b.getUTCDate() < a.getUTCDate() ? 1 : 0);
}

const howLong = (from: string, to: string) => {
  const days = daysBetween(from, to);
  const months = monthsBetween(from, to);
  return days < 14 ? plural(days, "day") : days < 60 ? plural(Math.floor(days / 7), "week") : months < 24 ? plural(Math.max(1, months), "month") : plural(Math.floor(months / 12), "year");
};

/** "today", "yesterday", "5 days ago", "2 weeks ago", "3 months ago". */
export function ago(date: string, today: string) {
  const days = daysBetween(date, today);
  return days <= 0 ? "today" : days === 1 ? "yesterday" : `${howLong(date, today)} ago`;
}

/** "Technical update 2 weeks ago · design is 3 months old". */
export function lastWorkedOn(last: { type: WorkType; doneAt: string }[], today: string) {
  const [newest, ...others] = [...last].sort((a, b) => b.doneAt.localeCompare(a.doneAt));
  if (!newest) return "Nothing is logged yet";
  const older = others.filter((o) => (o.type === "design" || o.type === "technical") && daysBetween(o.doneAt, today) >= 14).map((o) => `${o.type} is ${howLong(o.doneAt, today)} old`);
  return [`${newest.type === "other" ? "Other work" : `${WORK_LABELS[newest.type]} update`} ${ago(newest.doneAt, today)}`, ...older].join(" · ");
}

/** "45 min", "2 h", "1 h 30 min". */
export const minutesText = (m: number) => [m >= 60 && `${Math.floor(m / 60)} h`, m % 60 > 0 && `${m % 60} min`].filter(Boolean).join(" ");

export const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
