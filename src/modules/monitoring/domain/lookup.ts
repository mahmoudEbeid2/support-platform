import { connect } from "node:net";
import type { Fetcher } from "@/core/http/safe-fetch";
import { NotRegisteredError, parseMy, parseRdap, parseSellers, parseTr, registrarRdap, type DomainData } from "./parse";

/** One question to a WHOIS server on port 43. */
export type WhoisQuery = (server: string, domain: string, signal: AbortSignal) => Promise<string>;

export const queryWhois = (server: string, domain: string, signal: AbortSignal, port = 43): Promise<string> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const socket = connect({ host: server, port, signal });
    const stop = (err: Error) => {
      socket.destroy();
      reject(err);
    };
    // For the whole answer, not only for a silent socket.
    const timer = setTimeout(() => stop(new Error(`${server} did not answer in time`)), 15_000);
    socket.once("close", () => clearTimeout(timer));
    socket.once("connect", () => socket.write(`${domain}\r\n`));
    socket.on("data", (chunk: Buffer) => {
      chunks.push(chunk);
      size += chunk.length;
      if (size > 64 * 1024) stop(new Error(`${server} sent too much data`));
    });
    socket.once("error", stop);
    socket.once("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      if (text.trim()) resolve(text);
      else stop(new Error(`${server} sent an empty answer`));
    });
  });

export interface Lookup {
  data: DomainData;
  raw: string;
  source: "rdap" | "whois";
}

export interface LookupPlan {
  /** Questions to the same server go one after the other. */
  server: string;
  run(signal: AbortSignal): Promise<Lookup>;
}

const WHOIS = {
  tr: { server: "whois.trabis.gov.tr", parse: parseTr },
  my: { server: "whois.mynic.my", parse: parseMy },
};
/** An answer we kept. */
export function readStored(domain: string, { raw, source }: Pick<Lookup, "raw" | "source">): DomainData {
  const tld = domain.split(".").at(-1)!;
  if (source === "whois") return WHOIS[tld as keyof typeof WHOIS].parse(raw, domain);
  // Who sold it is asked somewhere else, so this answer doesn't know.
  return { ...parseRdap(raw, domain), reseller: undefined };
}
const VERISIGN = (tld: string) => `https://rdap.verisign.com/${tld}/v1/`;
type Registry = "dns" | "ipv4" | "ipv6";
const bootstrap = new Map<Registry, { at: number; services: [string, string][] }>();

/** IANA's list of RDAP servers: TLD or address range → base URL. Changes rarely, so once a day is enough. */
export async function rdapServices(registry: Registry, get: Fetcher) {
  const cached = bootstrap.get(registry);
  if (cached && Date.now() - cached.at <= 86_400_000) return cached.services;
  const res = await get(`https://data.iana.org/rdap/${registry}.json`);
  if (res.status !== 200) throw new Error(`The list of RDAP servers returned HTTP ${res.status}`);
  const json = JSON.parse(res.body) as { services: [string[], string[]][] };
  const services = json.services.flatMap(([keys, urls]) => {
    const url = urls.find((u) => u.startsWith("https://"));
    return url ? keys.map((k): [string, string] => [k.toLowerCase(), url.endsWith("/") ? url : `${url}/`]) : [];
  });
  bootstrap.set(registry, { at: Date.now(), services });
  return services;
}
/** For tests. */
export const forgetBootstrap = () => bootstrap.clear();

/**
 * The registry names the registrar, but only the registrar knows its reseller, and
 * sometimes its own website. Nice to have: a failure here never fails the lookup.
 */
async function askRegistrar(data: DomainData, body: string, get: Fetcher, signal: AbortSignal): Promise<DomainData> {
  if (data.reseller) return data;
  const url = registrarRdap(body);
  if (!url) return data;
  try {
    const res = await get(url, { signal, timeoutMs: 10_000, headers: { accept: "application/rdap+json" } });
    const json = JSON.parse(res.body) as { objectClassName?: string } & Parameters<typeof parseSellers>[0];
    if (res.status !== 200 || json.objectClassName !== "domain") throw new Error("Not an RDAP answer");
    const { reseller, registrarUrl } = parseSellers(json);
    return { ...data, reseller, registrarUrl: data.registrarUrl ?? registrarUrl };
  } catch {
    signal.throwIfAborted();
    return { ...data, reseller: undefined };
  }
}

/** Where to ask about a registrable domain, and how to read the answer. */
export async function planLookup(domain: string, deps: { get: Fetcher; whois: WhoisQuery }): Promise<LookupPlan> {
  const tld = domain.split(".").at(-1)!;
  if (tld === "tr" || tld === "my") {
    const { server, parse } = WHOIS[tld];
    return {
      server,
      async run(signal) {
        const raw = await deps.whois(server, domain, signal);
        return { data: parse(raw, domain), raw, source: "whois" };
      },
    };
  }
  const base = tld === "com" || tld === "net" ? VERISIGN(tld) : (await rdapServices("dns", deps.get)).find(([t]) => t === tld)?.[1];
  if (!base) throw new Error(`There is no lookup service for .${tld}. Enter the date by hand.`);
  return {
    server: new URL(base).host,
    async run(signal) {
      const res = await deps.get(`${base}domain/${domain}`, { signal, headers: { accept: "application/rdap+json" } });
      if (res.status === 404) throw new NotRegisteredError(domain);
      if (res.status !== 200) throw new Error(`${new URL(base).host} returned HTTP ${res.status}`);
      return { data: await askRegistrar(parseRdap(res.body, domain), res.body, deps.get, signal), raw: res.body, source: "rdap" };
    },
  };
}
