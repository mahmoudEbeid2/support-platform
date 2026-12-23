import { connect } from "node:net";
import type { Fetcher } from "@/core/http/safe-fetch";
import { NotRegisteredError, parseMy, parseRdap, parseTr, type DomainData } from "./parse";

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
const VERISIGN = (tld: string) => `https://rdap.verisign.com/${tld}/v1/`;
const BOOTSTRAP = "https://data.iana.org/rdap/dns.json";

let bootstrap: { at: number; servers: Map<string, string> } | undefined;

/** IANA's list of RDAP servers. Changes rarely, so once a day is enough. */
async function rdapServer(tld: string, get: Fetcher) {
  if (!bootstrap || Date.now() - bootstrap.at > 86_400_000) {
    const res = await get(BOOTSTRAP);
    if (res.status !== 200) throw new Error(`The list of RDAP servers returned HTTP ${res.status}`);
    const { services } = JSON.parse(res.body) as { services: [string[], string[]][] };
    const servers = new Map(
      services.flatMap(([tlds, urls]) => {
        const url = urls.find((u) => u.startsWith("https://"));
        return url ? tlds.map((t) => [t.toLowerCase(), url.endsWith("/") ? url : `${url}/`] as const) : [];
      }),
    );
    bootstrap = { at: Date.now(), servers };
  }
  return bootstrap.servers.get(tld);
}
/** For tests. */
export const forgetBootstrap = () => (bootstrap = undefined);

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
  const base = tld === "com" || tld === "net" ? VERISIGN(tld) : await rdapServer(tld, deps.get);
  if (!base) throw new Error(`There is no lookup service for .${tld}. Enter the date by hand.`);
  return {
    server: new URL(base).host,
    async run(signal) {
      const res = await deps.get(`${base}domain/${domain}`, { signal, headers: { accept: "application/rdap+json" } });
      if (res.status === 404) throw new NotRegisteredError(domain);
      if (res.status !== 200) throw new Error(`${new URL(base).host} returned HTTP ${res.status}`);
      return { data: parseRdap(res.body, domain), raw: res.body, source: "rdap" };
    },
  };
}
