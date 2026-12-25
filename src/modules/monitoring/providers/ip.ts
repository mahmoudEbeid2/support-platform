import { Resolver } from "node:dns/promises";
import { BlockList, isIPv6 } from "node:net";
import { eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import type { Fetcher } from "@/core/http/safe-fetch";
import { rdapServices } from "../domain/lookup";
import { ipInfo } from "../schema";
import type { IpOwner } from "@/core/providers/providers";

/* ---------- RDAP: who owns the address ---------- */

type Entity = { roles?: string[]; vcardArray?: [string, [string, unknown, string, unknown][]] };

export function parseIpRdap(body: string): Pick<IpOwner, "org" | "network" | "country"> {
  const json = JSON.parse(body) as { objectClassName?: string; name?: string; country?: string; entities?: Entity[] };
  if (json.objectClassName !== "ip network") throw new Error("Not an RDAP answer for an address");
  const card = (e: Entity, field: string) => e.vcardArray?.[1]?.find((f) => f[0] === field)?.[3];
  // RIPE lists its maintainers ("HOS-GUN") as registrants too. Only companies count, never a person.
  const owner = json.entities?.find((e) => e.roles?.includes("registrant") && card(e, "kind") === "org");
  const org = owner && card(owner, "fn");
  return {
    org: typeof org === "string" && org.trim() ? org.trim() : null,
    network: json.name?.trim() || null,
    country: json.country?.trim().toUpperCase() || null,
  };
}

/** The most exact range wins, as in a routing table. */
export function serverFor(ip: string, services: [string, string][]) {
  const type = isIPv6(ip) ? "ipv6" : "ipv4";
  let best: { bits: number; url: string } | undefined;
  for (const [range, url] of services) {
    const [net, bits] = range.split("/");
    const list = new BlockList();
    list.addSubnet(net!, Number(bits), type);
    if (list.check(ip, type) && (!best || Number(bits) > best.bits)) best = { bits: Number(bits), url };
  }
  return best?.url;
}

/* ---------- The network that carries it. RDAP doesn't tell, so we ask Team Cymru's DNS service. ---------- */

export type AsInfo = Pick<IpOwner, "asn" | "asName" | "country">;

/** `4.3.2.1` for 1.2.3.4, and one label per hex digit for IPv6. */
export function originName(ip: string) {
  if (!isIPv6(ip)) return `${ip.split(".").reverse().join(".")}.origin.asn.cymru.com`;
  const [head = "", tail = ""] = ip.split("::");
  const groups = (s: string) => (s ? s.split(":") : []);
  const [a, b] = [groups(head), groups(tail)];
  const all = [...a, ...Array<string>(8 - a.length - b.length).fill("0"), ...b];
  return `${[...all.map((g) => g.padStart(4, "0")).join("")].reverse().join(".")}.origin6.asn.cymru.com`;
}

/** "24940 | 213.133.96.0/19 | DE | ripencc | 2002-05-23", one line per range. */
export function parseOrigin(lines: string[]): { asn: number; country: string | null } | null {
  const [best] = lines
    .map((l) => l.split("|").map((f) => f.trim()))
    .filter(([asn]) => /^\d+/.test(asn ?? ""))
    .sort((a, b) => Number(b[1]?.split("/")[1]) - Number(a[1]?.split("/")[1]));
  return best ? { asn: parseInt(best[0]!, 10), country: best[2] || null } : null;
}

/** "24940 | DE | ripencc | 2002-06-03 | HETZNER-AS - Hetzner Online GmbH, DE" → "Hetzner Online GmbH" */
export const parseAsName = (line: string | undefined) =>
  line?.split("|")[4]?.trim().replace(/,\s*[A-Z]{2}$/, "").replace(/^\S+ - /, "") || null;

export type AsnLookup = (ip: string) => Promise<AsInfo>;

export const liveAsn: AsnLookup = async (ip) => {
  const resolver = new Resolver({ timeout: 3000, tries: 2 });
  const txt = async (name: string) => {
    try {
      return (await resolver.resolveTxt(name)).map((parts) => parts.join(""));
    } catch (err) {
      if (["ENOTFOUND", "ENODATA"].includes((err as NodeJS.ErrnoException).code ?? "")) return [];
      throw err;
    }
  };
  const origin = parseOrigin(await txt(originName(ip)));
  if (!origin) return { asn: null, asName: null, country: null };
  const [name] = await txt(`AS${origin.asn}.asn.cymru.com`).catch(() => []);
  return { ...origin, asName: parseAsName(name) };
};

/* ---------- Both, with a cache ---------- */

const KEEP_MS = 7 * 86_400_000;

export interface IpDeps {
  get: Fetcher;
  asn: AsnLookup;
  now(): Date;
}

export async function cachedIp(ip: string, now: Date): Promise<{ owner: IpOwner; fresh: boolean } | null> {
  const [row] = await db.select().from(ipInfo).where(eq(ipInfo.ip, ip));
  if (!row) return null;
  const { org, network, asn, asName, country } = row;
  return { owner: { org, network, asn, asName, country }, fresh: now.getTime() - row.checkedAt.getTime() < KEEP_MS };
}

export async function askIp(ip: string, server: string, deps: IpDeps, signal: AbortSignal): Promise<IpOwner> {
  const [res, as] = await Promise.all([
    deps.get(`${server}ip/${ip}`, { signal, headers: { accept: "application/rdap+json" } }),
    // Nice to have: the owner's name is enough most of the time.
    deps.asn(ip).catch(() => null),
  ]);
  if (res.status !== 200) throw new Error(`${new URL(server).host} returned HTTP ${res.status}`);
  const rdap = parseIpRdap(res.body);
  const owner: IpOwner = { ...rdap, country: rdap.country ?? as?.country ?? null, asn: as?.asn ?? null, asName: as?.asName ?? null };
  // Without the network number, ask again tomorrow.
  if (as) {
    const set = { ...owner, checkedAt: deps.now() };
    await db.insert(ipInfo).values({ ip, ...set }).onConflictDoUpdate({ target: ipInfo.ip, set });
  }
  return owner;
}

export async function ipServer(ip: string, get: Fetcher) {
  const url = serverFor(ip, await rdapServices(isIPv6(ip) ? "ipv6" : "ipv4", get));
  if (!url) throw new Error(`No registry knows ${ip}`);
  return url;
}
