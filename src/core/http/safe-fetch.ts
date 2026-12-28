import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { gunzipSync } from "node:zlib";
import { Agent, buildConnector, fetch, type Dispatcher } from "undici";

export const USER_AGENT = "SupportMonitor/1.0 (+site monitoring)";

// Users type any domain, and the app sits next to the database on a Docker
// network. Refuse every address that isn't on the public internet.
const blocked = new BlockList();
for (const [net, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) blocked.addSubnet(net, prefix, "ipv4");

const publicV6 = new BlockList();
publicV6.addSubnet("2000::", 3, "ipv6");
// Inside 2000::/3 but embed or tunnel IPv4 addresses.
const tunnelV6 = new BlockList();
tunnelV6.addSubnet("2002::", 16, "ipv6");
tunnelV6.addSubnet("2001::", 32, "ipv6");

export function isPublicIp(ip: string) {
  const v = isIP(ip);
  if (v === 4) return !blocked.check(ip, "ipv4");
  if (v === 6) return publicV6.check(ip, "ipv6") && !tunnelV6.check(ip, "ipv6");
  return false;
}

/** Checked at connect time, so DNS can't change between the check and the request. */
export const safeLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...(options as LookupOptions), all: true }, (err, addresses) => {
    const list = addresses as LookupAddress[];
    if (err) return callback(err, "", 0);
    if (!list.length || list.some((a) => !isPublicIp(a.address))) {
      return callback(new Error(`${hostname} points to a private address`), "", 0);
    }
    if ((options as LookupOptions).all) {
      return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    }
    callback(null, list[0]!.address, list[0]!.family);
  });
};

/** A literal IP never reaches `lookup`. */
function assertPublic(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "");
  if (isIP(host) && !isPublicIp(host)) throw new Error(`${host} is a private address`);
}

const connect = buildConnector({ lookup: safeLookup, timeout: 10_000 });
const agent = new Agent({
  connect(opts, cb) {
    try {
      assertPublic(opts.hostname);
    } catch (err) {
      return cb(err as Error, null);
    }
    connect(opts, cb);
  },
});

export interface FetchResult {
  status: number;
  /** After redirects. */
  url: string;
  headers: { get(name: string): string | null };
  /** Empty when `binary` was asked for. */
  body: string;
  /** Only with `binary`: the file as it is. */
  bytes?: Buffer;
}

export interface FetchOptions {
  method?: "GET" | "HEAD" | "POST";
  /** With POST. It is never sent on to another address. */
  body?: string;
  timeoutMs?: number;
  maxBytes?: number;
  binary?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export type Fetcher = (url: string, o?: FetchOptions) => Promise<FetchResult>;

const MAX_REDIRECTS = 10;

/** Only web pages: `data:` and the like never leave the server, so they would pass every other check. */
function assertWeb(url: string) {
  const { protocol, hostname } = new URL(url);
  if (protocol !== "http:" && protocol !== "https:") throw new Error(`Only http and https addresses can be opened, not ${protocol}`);
  assertPublic(hostname);
}

/** For every address that comes from a person or from a site. The time limit is for all the redirects together. */
export const fetchWith = (dispatcher: Dispatcher): Fetcher => async (url, o = {}) => {
  const { timeoutMs = 15_000, maxBytes = 5 * 1024 * 1024 } = o;
  const timeout = AbortSignal.timeout(timeoutMs);
  const signal = o.signal ? AbortSignal.any([o.signal, timeout]) : timeout;
  let headers = o.headers;
  let res: Awaited<ReturnType<typeof fetch>>;
  for (let hops = 0; ; hops++) {
    assertWeb(url);
    res = await fetch(url, { dispatcher, method: o.method ?? "GET", headers: { "user-agent": USER_AGENT, ...headers }, body: o.body, signal, redirect: "manual" });
    const to = [301, 302, 303, 307, 308].includes(res.status) ? res.headers.get("location") : null;
    if (!to) break;
    await res.body?.cancel();
    if (o.method === "POST") throw new Error("it sent us to another address");
    if (hops === MAX_REDIRECTS) throw new Error("redirect count exceeded");
    const next = new URL(to, url);
    // What we send to one server is not for another one.
    if (next.origin !== new URL(url).origin && headers) headers = Object.fromEntries(Object.entries(headers).filter(([name]) => !/^(authorization|cookie)$/i.test(name)));
    url = next.href;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of res.body ?? []) {
    chunks.push(chunk as Uint8Array);
    size += (chunk as Uint8Array).length;
    if (size >= maxBytes) break;
  }
  const file = Buffer.concat(chunks).subarray(0, maxBytes);
  const answer = { status: res.status, url, headers: res.headers };
  return o.binary ? { ...answer, body: "", bytes: file } : { ...answer, body: unzip(file, maxBytes).toString("utf8") };
};

export const safeFetch = fetchWith(agent);

/** A `.gz` file, such as `sitemap.xml.gz`. The size limit also stops zip bombs. */
export function unzip(body: Buffer, maxBytes: number) {
  if (body[0] !== 0x1f || body[1] !== 0x8b) return body;
  try {
    return gunzipSync(body, { maxOutputLength: maxBytes });
  } catch {
    return body;
  }
}

/** The useful part of a network error ("ENOTFOUND", "certificate has expired"…). */
export function describeError(err: unknown): string {
  let e = err as Error & { cause?: unknown; code?: string };
  while (e?.cause instanceof Error) e = e.cause as typeof e;
  if (e?.name === "TimeoutError") return "Timed out";
  return e?.code ? `${e.code}: ${e.message}` : (e?.message ?? String(err));
}
