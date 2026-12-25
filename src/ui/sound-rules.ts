import type { InboxItem } from "@/core/inbox/service";
import { ALARM_CATEGORIES, NEWS_CATEGORIES, type NewsCategory } from "@/core/notifications/categories";
import { quietUntil } from "@/core/notifications/quiet";

/** What plays when, without playing it. */
export const LEVELS = ["info", "warning", "critical"] as const;
export type Level = (typeof LEVELS)[number];

/** Tickets and mentions stay soft, also urgent ones. What is critical in the pages or the renewals doesn't sound like a site that is down. */
export const levelOf = ({ category, severity }: Pick<InboxItem, "category" | "severity">): Level =>
  category === "tickets" || category === "chat" ? "info" : severity === "critical" && !ALARM_CATEGORIES.includes(category) ? "warning" : severity;

/** For this browser: a computer at work can be loud, and a phone silent. */
export interface SoundSettings {
  /** Null: nobody chose yet, so the top bar asks. */
  on: boolean | null;
  /** From 0 to 100. */
  volume: number;
  /** Categories without a sound. */
  off: NewsCategory[];
  /** Again and again until someone is on it. */
  repeat: boolean;
  /** During the quiet hours only critical news makes a sound. */
  quiet: boolean;
  /** A tick for each message in the open channel. */
  tick: boolean;
}
export const SOUND_DEFAULTS: SoundSettings = { on: null, volume: 70, off: [], repeat: true, quiet: true, tick: false };

/** What the browser kept, or the default for each part that makes no sense. */
export function readSound(text: string | null): SoundSettings {
  let v: Partial<Record<keyof SoundSettings, unknown>> = {};
  try {
    v = (JSON.parse(text ?? "{}") as typeof v | null) ?? {};
  } catch { /* Someone changed it by hand. */ }
  const d = SOUND_DEFAULTS;
  const yes = (key: "repeat" | "quiet" | "tick") => (typeof v[key] === "boolean" ? v[key] : d[key]);
  return {
    on: typeof v.on === "boolean" ? v.on : d.on,
    volume: typeof v.volume === "number" && v.volume >= 0 && v.volume <= 100 ? v.volume : d.volume,
    off: Array.isArray(v.off) ? NEWS_CATEGORIES.filter((c) => (v.off as unknown[]).includes(c)) : d.off,
    repeat: yes("repeat"), quiet: yes("quiet"), tick: yes("tick"),
  };
}

export interface QuietHours { from: string; to: string; timezone: string }
export const isQuiet = (q: QuietHours, now = new Date()) => quietUntil(now, q.timezone, q.from, q.to) !== null;

export function mayPlay(s: SoundSettings, sound: { level: Level | "tick"; category?: NewsCategory }, quietNow: boolean) {
  if (!s.on || s.volume === 0) return false;
  if (sound.category && s.off.includes(sound.category)) return false;
  if (sound.level === "tick" && !s.tick) return false;
  return sound.level === "critical" || !(s.quiet && quietNow);
}

/** Several things at once make one sound: the strongest. */
export function loudest(items: Pick<InboxItem, "category" | "severity">[], s: SoundSettings, quietNow: boolean): Level | null {
  const levels = items.filter((i) => mayPlay(s, { level: levelOf(i), category: i.category }, quietNow)).map(levelOf);
  return LEVELS.findLast((l) => levels.includes(l)) ?? null;
}

/** Whether the alarm goes on. The server only names what nobody took and this person didn't open. */
export const isRinging = (alarms: { category: NewsCategory }[], s: SoundSettings) => s.repeat && alarms.some((a) => mayPlay(s, { level: "critical", category: a.category }, false));

/* ---------- What is new ---------- */

export interface Seen { ids: Set<string>; newest: string }
/** Saved a little later than one that was made after it. */
const LATE_MS = 120_000;

/**
 * What came since the last answer. The list moves up when something is read, so an
 * older one can show up in it for the first time: that one is not new.
 */
export function newsSince(seen: Seen | null, items: InboxItem[]): { fresh: InboxItem[]; seen: Seen } {
  const newest = items.reduce((m, i) => (i.at > m ? i.at : m), seen?.newest ?? "");
  const next = { ids: new Set([...(seen?.ids ?? []), ...items.map((i) => i.id)]), newest };
  if (!seen) return { fresh: [], seen: next };
  const from = seen.newest ? Date.parse(seen.newest) - LATE_MS : 0;
  return { fresh: items.filter((i) => i.unread && !i.over && !seen.ids.has(i.id) && Date.parse(i.at) >= from), seen: next };
}
