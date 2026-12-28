// Pure data and text: the browser uses it too.
import type { Place, PlaceState } from "../reach/words";

export type SpreadState = "same" | "different" | "none";
/** What one resolver said. */
export interface SpreadRow {
  name: string;
  place: string;
  ip: string;
  state: SpreadState;
  ms: number | null;
  /** For each name: example.com and www.example.com. */
  answers: { host: string; state: SpreadState; got: string[] }[];
}
export interface Expected { host: string; a: string[]; aaaa: string[]; cname: string[]; /** `ours`: only our own DNS server said so. */ from: "authoritative" | "baseline" | "ours" }
export interface SpreadResult {
  expected: Expected[];
  rows: SpreadRow[];
  /** Only when someone asked for it. */
  more?: { type: "MX" | "NS"; expected: string[]; rows: { name: string; place: string; state: SpreadState; got: string[] }[] }[];
}

/** A change reaches everyone within this time. */
export const SPREAD_HOURS = 48;

export function spreadCounts(r: Pick<SpreadResult, "rows">) {
  const clear = r.rows.filter((x) => x.state !== "none");
  const wrong = clear.filter((x) => x.state === "different");
  /** What they say instead. */
  const other = [...new Set(wrong.flatMap((x) => x.answers.filter((a) => a.state === "different").flatMap((a) => a.got)))];
  return { all: clear.length, wrong: wrong.length, silent: r.rows.length - clear.length, other };
}

const shortList = (list: string[]) => (list.length ? `${list.slice(0, 3).join(", ")}${list.length > 3 ? ` and ${list.length - 3} more` : ""}` : "none");

/** `changedAt`: a change that isn't everywhere yet. */
export function spreadSummary(r: Pick<SpreadResult, "rows">, changedAt: string | Date | null, now = Date.now()): { text: string; hint: string; tone: "ok" | "warn" | "off" } {
  const { all, wrong, silent, other } = spreadCounts(r);
  const quiet = silent ? `${silent} didn't answer` : "";
  if (!all) return { text: "No DNS server answered us", hint: "Try again in a minute.", tone: "off" };
  if (!wrong) return { text: "Same everywhere", hint: quiet, tone: "ok" };
  const spreading = changedAt !== null && now - new Date(changedAt).getTime() < SPREAD_HOURS * 3_600_000;
  return spreading
    ? { text: `${wrong} of ${all} still show the old address (${shortList(other)})`, hint: "DNS is still spreading, usually up to 24–48 h.", tone: "warn" }
    : { text: `${wrong} of ${all} show another address (${shortList(other)})`, hint: quiet, tone: "warn" };
}

export interface WhereRow {
  place: string;
  /** The DNS servers there. */
  dns: { name: string; state: SpreadState; got: string[] }[];
  /** Null: nobody opened it from there. */
  opens: Place | null;
}

const countryOf = (name: string) => name.split(",")[0]!.trim();

/** One row for each place: what DNS says there, and whether the site opens. */
export function whereRows(dns: SpreadResult | null, places: Place[]): WhereRow[] {
  const rows = new Map<string, WhereRow>();
  const row = (place: string) => { const r = rows.get(place) ?? { place, dns: [], opens: null }; rows.set(place, r); return r; };
  for (const r of dns?.rows ?? []) row(r.place).dns.push({ name: r.name, state: r.state, got: [...new Set(r.answers.filter((a) => a.state === "different").flatMap((a) => a.got))] });
  for (const p of places) {
    const r = row(countryOf(p.name));
    // Two places in one country: the one with a problem says more.
    if (!r.opens || (r.opens.state !== "down" && p.state === "down")) r.opens = p;
  }
  return [...rows.values()];
}

const MARK: Record<SpreadState | PlaceState, string> = { same: "✓", up: "✓", different: "✗", down: "✗", none: "⏱", unknown: "⏱" };

/** The result as it was, for a ticket. */
export function whereNote(w: { dns: { result: SpreadResult; at: string; changedAt: string | null } | null; reach: { places: Place[]; at: string } | null }, by: string, date: (d: string) => string) {
  const lines = whereRows(w.dns?.result ?? null, w.reach?.places ?? []).map((r) => {
    const parts = [...r.dns.map((d) => `DNS ${MARK[d.state]} ${d.name}${d.got.length ? ` (${d.got.slice(0, 3).join(", ")})` : ""}`), ...(r.opens ? [`opens ${MARK[r.opens.state]}${r.opens.ms === null ? "" : ` ${r.opens.ms} ms`}${r.opens.state === "down" ? ` (${r.opens.note})` : ""}`] : [])];
    return `- **${r.place}**: ${parts.join(" · ")}`;
  });
  const summary = w.dns && spreadSummary(w.dns.result, w.dns.changedAt, Date.parse(w.dns.at));
  return [
    `**Where does it work?** ${summary ? `DNS: ${summary.text}.` : ""} Attached by ${by}.`, "", ...lines, "",
    [w.dns && `DNS checked ${date(w.dns.at)}`, w.reach && `opened from other countries ${date(w.reach.at)}`].filter(Boolean).join(", "),
  ].join("\n").trim();
}
