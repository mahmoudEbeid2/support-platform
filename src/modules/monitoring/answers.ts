import { shortDuration } from "@/ui/format";
import type { getSiteContent } from "./content";
import { distinct } from "./dns-values";
import type { DnsData } from "./hourly/dns-records";
import type { ExpiryDate } from "./next-expiry";
import type { OpenProblem } from "./open-problems";
import type { SiteStatus } from "./statuses";

/** What a page says in big text, in the color of its status. */
export interface Answer {
  text: string;
  tone: "ok" | "warn" | "bad" | "off";
}

const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString("en")} ${n === 1 ? one : many}`;
type Problem = Pick<OpenProblem, "kind" | "tone">;
const toneOf = (problems: Problem[], kinds: string[]) => (problems.some((p) => kinds.includes(p.kind) && p.tone === "bad") ? "bad" : "warn");

/** "Is it online?" */
export function onlineAnswer({ status, downFor, problems }: { status: SiteStatus; downFor: number | null; problems: Problem[] }): Answer {
  switch (status) {
    case "down": return { text: downFor === null ? "Down" : `Down for ${shortDuration(downFor)}`, tone: "bad" };
    case "paused": return { text: "Paused, no alerts", tone: "off" };
    case "building": return { text: "Not yet, we are building it", tone: "off" };
    case "coming_soon": return { text: "Not yet, it is coming soon", tone: "off" };
    case "unknown": return { text: "Not checked yet", tone: "off" };
    case "blocked": return { text: "Can't tell, it blocks us", tone: "warn" };
    // A site can be critical for something else and still answer.
    default: return problems.some((p) => p.kind === "slow") ? { text: "Yes, but it is slow", tone: "warn" } : { text: "Yes, it is online", tone: "ok" };
  }
}

/** "in 5 days", "expired 2 days ago". */
export const untilWords = (days: number) => (days > 0 ? `in ${plural(days, "day")}` : days === 0 ? "expired today" : `expired ${plural(-days, "day")} ago`);

/** "What expires next?" Of the dates in order. */
export function expiryAnswer([next]: ExpiryDate[]): Answer {
  if (!next) return { text: "No dates yet", tone: "off" };
  return { text: `${next.label} ${untilWords(next.days)}`, tone: next.days <= 7 ? "bad" : next.days <= 30 ? "warn" : "ok" };
}

/** "Anything missing?" */
export function missingAnswer({ sitemap, woo }: Pick<Awaited<ReturnType<typeof getSiteContent>>, "sitemap" | "woo">, problems: Problem[], now: Date): Answer {
  const pages = sitemap.seen?.missingCount ?? 0;
  const dropped = woo?.categories.filter((c) => c.dropped).length ?? 0;
  const what = [...(pages ? [`${plural(pages, "page")} missing`] : []), ...(dropped ? [`${plural(dropped, "category", "categories")} lost products`] : [])];
  if (what.length) {
    const since = [pages ? sitemap.missingSince : null, dropped ? woo!.since : null].flatMap((d) => d?.getTime() ?? []);
    return { text: what.join(", ") + (since.length ? `, for ${shortDuration(now.getTime() - Math.min(...since))}` : ""), tone: toneOf(problems, ["sitemap_pages", "woo"]) };
  }
  if (sitemap.broken) return { text: "Can't tell, the sitemap is broken", tone: "warn" };
  return sitemap.seen || woo?.seen ? { text: "Nothing missing", tone: "ok" } : { text: "Not checked yet", tone: "off" };
}

/** Null: never seen. */
type Values = string[] | null;
export interface DnsRow { label: string; normal: Values; now: Values; changed: boolean }

const values = (v?: string[]): Values => (v ? distinct(v) : null);
const lock = (v?: boolean): Values => (v === undefined ? null : [v ? "On" : "Off"]);

/** The records next to how they normally are. */
export function dnsRows(normal: DnsData | null, seen: DnsData | null): DnsRow[] {
  const row = (label: string, a: Values, b: Values): DnsRow => ({ label, normal: a, now: b, changed: !!a && !!b && a.join() !== b.join() });
  return [
    row("Address (A)", values(normal?.a), values(seen?.a)),
    row("Email (MX)", values(normal?.mx), values(seen?.mx)),
    row("Nameservers", values(normal?.ns), values(seen?.ns)),
    row("Transfer lock", lock(normal?.locked), lock(seen?.locked)),
  ];
}

/** "DNS & email" */
export function dnsAnswer(rows: DnsRow[], problems: Problem[]): Answer {
  const changed = rows.filter((r) => r.changed);
  if (changed.length) return { text: changed.length === 1 ? `${changed[0]!.label} changed` : `${changed.length} records changed`, tone: toneOf(problems, ["dns_a", "dns_mx", "domain_ns", "domain_lock"]) };
  return rows.some((r) => r.now) ? { text: "Same as normal", tone: "ok" } : { text: "Not checked yet", tone: "off" };
}
