import { Resolver } from "node:dns/promises";
import { z } from "zod";
import { type Fetcher, isPublicIp, safeFetch } from "@/core/http/safe-fetch";
import { distinct } from "../dns-values";
import { DOH, type PublicResolver } from "./resolvers";
import type { Expected, SpreadResult, SpreadRow, SpreadState } from "./words";

export type RecordType = "A" | "AAAA" | "CNAME" | "MX" | "NS";
/** `server` null: our own. An empty list is an answer too: there is no such record. Throws when nobody answered. */
export type Ask = (server: string | null, name: string, type: RecordType) => Promise<string[]>;

const WAIT_MS = 4_000;
const NO_RECORD = ["ENODATA", "ENOTFOUND"];
const clean = (name: string) => name.toLowerCase().replace(/\.$/, "");

const doh = z.object({ Status: z.number(), Answer: z.array(z.object({ type: z.number(), data: z.string() })).default([]) });
const CODES: Record<RecordType, number> = { A: 1, AAAA: 28, CNAME: 5, MX: 15, NS: 2 };
async function askHttps(url: string, name: string, type: RecordType, get: Fetcher) {
  const res = await get(`${url}?name=${encodeURIComponent(name)}&type=${type}`, { headers: { accept: "application/dns-json" }, timeoutMs: WAIT_MS, maxBytes: 100_000 });
  const { Status, Answer } = doh.parse(JSON.parse(res.body));
  // 3: there is no such name.
  if (Status !== 0 && Status !== 3) throw new Error(`DNS status ${Status}`);
  return Answer.filter((a) => a.type === CODES[type]).map((a) => clean(a.data));
}

/** UDP, and TCP for long answers. Only servers on the public internet. */
export const liveAsk = (get: Fetcher = safeFetch): Ask => async (server, name, type) => {
  if (server && !isPublicIp(server)) throw new Error(`${server} is a private address`);
  const dns = new Resolver({ timeout: 1_800, tries: 2 });
  if (server) dns.setServers([server.includes(":") ? `[${server}]` : server]);
  const stop = setTimeout(() => dns.cancel(), WAIT_MS);
  try {
    if (type === "A") return await dns.resolve4(name);
    if (type === "AAAA") return await dns.resolve6(name);
    if (type === "CNAME") return (await dns.resolveCname(name)).map(clean);
    if (type === "NS") return (await dns.resolveNs(name)).map(clean);
    return (await dns.resolveMx(name)).map((m) => `${m.priority} ${clean(m.exchange)}`);
  } catch (err) {
    if (NO_RECORD.includes((err as NodeJS.ErrnoException).code ?? "")) return [];
    const url = server && DOH[server];
    if (url) return askHttps(url, name, type, get);
    throw err;
  } finally {
    clearTimeout(stop);
  }
};

export interface SpreadSite { url: string; registrableDomain: string }
export interface SpreadOptions {
  resolvers: PublicResolver[];
  /** The normal addresses of the site, for when its own DNS servers don't answer. */
  baseline: string[];
  /** Other answers someone said are fine, for a site with a server in each country. */
  fine: string[];
  /** Also the email and name servers. */
  more?: boolean;
}

const sorted = (list: string[]) => distinct(list).sort();
const orNull = <T>(p: Promise<T>) => p.catch(() => null);
const overlap = (a: string[], b: string[]) => a.some((x) => b.includes(x));
export const agrees = (a: string[], b: string[]) => (!a.length && !b.length) || overlap(a, b);

/** The name and its twin with or without www. */
export function namesOf({ url, registrableDomain }: SpreadSite) {
  const host = new URL(url).hostname;
  const www = `www.${registrableDomain}`;
  return host === registrableDomain ? [host, www] : host === www ? [host, registrableDomain] : [host];
}

/** The DNS servers of the domain itself: what they say is what everyone should see. */
async function ownServers(ask: Ask, domain: string) {
  const names = (await orNull(ask(null, domain, "NS"))) ?? [];
  const found = await Promise.all(names.slice(0, 3).map((n) => orNull(ask(null, n, "A"))));
  // Someone can point the name of a DNS server at our own network.
  return distinct(found.flatMap((ips) => (ips ?? []).filter(isPublicIp).slice(0, 1)));
}

async function expectedOf(ask: Ask, host: string, servers: string[], baseline: string[]): Promise<Expected> {
  const from = async (server: string | null) => {
    const [a, aaaa, cname] = await Promise.all((["A", "AAAA", "CNAME"] as const).map((t) => orNull(ask(server, host, t))));
    return a ? { a, aaaa: aaaa ?? [], cname: cname ?? [] } : null;
  };
  const said = (await Promise.all(servers.map(from))).filter((x) => x !== null);
  if (said.length) return { host, a: sorted(said.flatMap((s) => s.a)), aaaa: sorted(said.flatMap((s) => s.aaaa)), cname: sorted(said.flatMap((s) => s.cname)), from: "authoritative" };
  if (baseline.length) return { host, a: sorted(baseline), aaaa: [], cname: [], from: "baseline" };
  const ours = await from(null);
  return { host, a: sorted(ours?.a ?? []), aaaa: sorted(ours?.aaaa ?? []), cname: sorted(ours?.cname ?? []), from: "ours" };
}

const worst = (states: SpreadState[]): SpreadState => (states.includes("different") ? "different" : states.includes("same") ? "same" : "none");

/** Asks every resolver at the same time, and compares each answer with what the domain's own DNS servers say. */
export async function lookAround(site: SpreadSite, o: SpreadOptions, ask: Ask = liveAsk()): Promise<SpreadResult> {
  const servers = await ownServers(ask, site.registrableDomain);
  const [main, ...twins] = await Promise.all(namesOf(site).map((host, i) => expectedOf(ask, host, servers, i ? [] : o.baseline)));
  const expected = [main!, ...twins.filter((t) => t.a.length || t.cname.length)];

  const answer = async (server: string, e: Expected): Promise<SpreadRow["answers"][number]> => {
    const [a, aaaa, cname] = await Promise.all((["A", "AAAA", "CNAME"] as const).map((t) => orNull(ask(server, e.host, t))));
    if (!a) return { host: e.host, state: "none", got: [] };
    const got = sorted([...a, ...(aaaa ?? [])]);
    // Only a name of another network is known: it gives each country an address of its own.
    if (e.cname.length && !e.a.length) {
      const right = cname?.length ? overlap(e.cname, cname) : a.length > 0;
      return { host: e.host, state: right || overlap([...got, ...(cname ?? [])], o.fine) ? "same" : "different", got: right || !cname?.length ? got : sorted(cname) };
    }
    const v4 = agrees([...e.a, ...(e.a.length ? o.fine : [])], a);
    const v6 = !e.aaaa.length || !aaaa?.length || agrees([...e.aaaa, ...o.fine], aaaa);
    return { host: e.host, state: v4 && v6 ? "same" : "different", got };
  };
  const rows = await Promise.all(o.resolvers.map(async (r): Promise<SpreadRow> => {
    const started = Date.now();
    const answers = await Promise.all(expected.map((e) => answer(r.ip, e)));
    const state = worst(answers.map((a) => a.state));
    return { ...r, state, ms: state === "none" ? null : Date.now() - started, answers };
  }));
  if (!o.more) return { expected, rows };

  const more = await Promise.all((["MX", "NS"] as const).map(async (type) => {
    const said = (await Promise.all((servers.length ? servers : [null]).map((s) => orNull(ask(s, site.registrableDomain, type))))).find((x) => x !== null) ?? [];
    const right = sorted(said);
    return {
      type, expected: right,
      rows: await Promise.all(o.resolvers.map(async ({ name, place, ip }) => {
        const got = await orNull(ask(ip, site.registrableDomain, type));
        return { name, place, state: !got ? ("none" as const) : sorted(got).join() === right.join() ? ("same" as const) : ("different" as const), got: sorted(got ?? []) };
      })),
    };
  }));
  return { expected, rows, more };
}
