import { lookup as dnsLookup, type LookupAddress, type LookupOptions } from "node:dns";
import { BlockList, isIP, type LookupFunction } from "node:net";
import { gunzipSync } from "node:zlib";
import { Agent, buildConnector, fetch } from "undici";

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

const connect = buildConnector({ lookup: safeLookup, timeout: 10_000 });
const agent = new Agent({
  connect(opts, cb) {
    // A literal IP never reaches `lookup`. This also covers redirects.
    const host = opts.hostname.replace(/^\[|\]$/g, "");
    if (isIP(host) && !isPublicIp(host)) return cb(new Error(`${host} is a private address`), null);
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
  method?: "GET" | "HEAD";
  timeoutMs?: number;
  maxBytes?: number;
  binary?: boolean;
  headers?: Record<string, string>;
  signal?: AbortSignal;
}

export type Fetcher = (url: string, o?: FetchOptions) => Promise<FetchResult>;

export const safeFetch: Fetcher = async (url, o = {}) => {
  const { timeoutMs = 15_000, maxBytes = 5 * 1024 * 1024 } = o;
  const timeout = AbortSignal.timeout(timeoutMs);
  const res = await fetch(url, {
    dispatcher: agent,
    method: o.method ?? "GET",
    headers: { "user-agent": USER_AGENT, ...o.headers },
    signal: o.signal ? AbortSignal.any([o.signal, timeout]) : timeout,
  });
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Leaving the loop early cancels the stream.
  for await (const chunk of res.body ?? []) {
    chunks.push(chunk as Uint8Array);
    size += (chunk as Uint8Array).length;
    if (size >= maxBytes) break;
  }
  const file = Buffer.concat(chunks).subarray(0, maxBytes);
  const answer = { status: res.status, url: res.url, headers: res.headers };
  return o.binary ? { ...answer, body: "", bytes: file } : { ...answer, body: unzip(file, maxBytes).toString("utf8") };
};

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
