import { BlockList, isIP } from "node:net";
import type { MailDns } from "./dns";

export interface Spf {
  records: string[];
  /** Whether it lets this address send. */
  result: "pass" | "fail" | "softfail" | "neutral" | "none";
  /** Everything it needs, also what comes after the match. More than ten is an error for whoever receives the email. */
  lookups: number;
  /** How it ends: "~", "-", "+", "?". Null: without an end. */
  all: string | null;
  /** Domains that are included, at any depth. */
  includes: string[];
  /** Included, but without a record of their own. That breaks the whole record. */
  broken: string[];
}
export const MAX_LOOKUPS = 10;
/** Where we stop reading. */
const ENOUGH = 40;

const isSpf = (txt: string) => /^v=spf1(\s|$)/i.test(txt.trim());
const RESULT = { "+": "pass", "-": "fail", "~": "softfail", "?": "neutral" } as const;
const isKind = (q: string): q is keyof typeof RESULT => q in RESULT;
const term = (text: string) => {
  const m = /^([+\-~?]?)([a-z0-9]+)(?:[:=](.+?))?(?:\/(\d+))?(?:\/\/\d+)?$/i.exec(text);
  return m && { qualifier: m[1] || "+", name: m[2]!.toLowerCase(), value: m[3]?.toLowerCase(), prefix: m[4] };
};
export const spfTerms = (record: string) => record.trim().split(/\s+/).slice(1);

function covers(net: string, prefix: number, ip: string) {
  if (isIP(net) !== isIP(ip)) return false;
  const kind = isIP(ip) === 6 ? "ipv6" : "ipv4";
  if (prefix < 0 || prefix > (kind === "ipv6" ? 128 : 32)) return false;
  const list = new BlockList();
  list.addSubnet(net, prefix, kind);
  return list.check(ip, kind);
}

/** Reads the record of a domain the way a receiving server does. Without an address, nothing passes. */
export async function readSpf(domain: string, ip: string | null, dns: MailDns): Promise<Spf> {
  const records = (await dns.txt(domain)).filter(isSpf);
  const state = { lookups: 0, includes: new Set<string>(), broken: new Set<string>() };
  let all: string | null = null;

  const walk = async (name: string, record: string, top: boolean): Promise<Spf["result"]> => {
    let result: Spf["result"] | null = null;
    let next: string | null = null;
    for (const text of spfTerms(record)) {
      const t = term(text);
      if (!t || state.lookups > ENOUGH) continue;
      const host = t.value ?? name;
      let hit = false;
      // A name that depends on the email can't be looked up here. It still counts.
      const macro = host.includes("%");
      if (["include", "a", "mx", "ptr", "exists", "redirect"].includes(t.name)) state.lookups++;
      if (t.name === "all") {
        hit = true;
        if (top) all = t.qualifier;
      } else if (t.name === "ip4" || t.name === "ip6") {
        hit = !!ip && !!t.value && covers(t.value, Number(t.prefix ?? (t.name === "ip4" ? 32 : 128)), ip);
      } else if (macro) continue;
      else if (t.name === "a" || t.name === "mx") {
        const hosts = t.name === "a" ? [host] : (await dns.mx(host)).slice(0, 10).map((m) => m.exchange);
        const found = (await Promise.all(hosts.map((h) => dns.a(h)))).flat();
        hit = !!ip && found.some((f) => covers(f, Number(t.prefix ?? 32), ip));
      } else if (t.name === "include" && t.value) {
        const seen = state.includes.has(t.value);
        state.includes.add(t.value);
        const inner = (await dns.txt(t.value)).filter(isSpf);
        if (inner.length !== 1) state.broken.add(t.value);
        else if (!seen) hit = (await walk(t.value, inner[0]!, false)) === "pass";
      } else if (t.name === "redirect" && t.value) next = t.value;
      if (hit && result === null) result = isKind(t.qualifier) ? RESULT[t.qualifier] : "neutral";
    }
    if (next && result === null) {
      const inner = (await dns.txt(next)).filter(isSpf);
      if (inner.length !== 1) state.broken.add(next);
      else if (!state.includes.has(next)) {
        state.includes.add(next);
        return walk(next, inner[0]!, top);
      }
    }
    return result ?? "neutral";
  };
  const result = records.length ? await walk(domain, records[0]!, true) : "none";
  return { records, result, lookups: state.lookups, all, includes: [...state.includes], broken: [...state.broken] };
}

/** The record as it should be: one, with the server that sends, and with an end. */
export function suggestSpf(records: string[], add: string | null, broken: string[] = []) {
  const terms = [...new Set(records.flatMap(spfTerms))].filter((t) => !broken.some((b) => t.toLowerCase().endsWith(`include:${b}`)));
  const redirect = terms.find((t) => /^redirect=/i.test(t));
  const rest = terms.filter((t) => !/^[+\-~?]?all$/i.test(t) && t !== redirect);
  if (!records.length) rest.push("mx");
  if (add && !rest.some((t) => t.toLowerCase() === add)) rest.push(add);
  return ["v=spf1", ...rest, redirect ?? (terms.some((t) => /^-all$/i.test(t)) ? "-all" : "~all")].join(" ");
}
