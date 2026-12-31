import { Resolver } from "node:dns/promises";
import { isPublicIp } from "@/core/http/safe-fetch";

/** An empty list is an answer: there is no such record. Throws when nobody answered. */
export interface MailDns {
  txt(name: string): Promise<string[]>;
  a(name: string): Promise<string[]>;
  mx(name: string): Promise<{ priority: number; exchange: string }[]>;
  ptr(ip: string): Promise<string[]>;
  /** For blocklists. `own`: ask the servers of that list ourselves, without the resolver of this machine. */
  list(name: string, zone: string, own: boolean): Promise<string[]>;
}

const NONE = ["ENODATA", "ENOTFOUND"];
const orNone = (err: NodeJS.ErrnoException) => {
  if (NONE.includes(err.code ?? "")) return [];
  throw err;
};
const clean = (name: string) => name.toLowerCase().replace(/\.$/, "");
const resolver = (servers?: string[]) => {
  const r = new Resolver({ timeout: 2_500, tries: 2 });
  if (servers) r.setServers(servers);
  return r;
};

/** The name servers of a zone, found once an hour. */
const zones = new Map<string, { until: number; servers: Promise<string[]> }>();
function serversOf(zone: string) {
  const hit = zones.get(zone);
  if (hit && hit.until > Date.now()) return hit.servers;
  const find = async () => {
    const names = await resolver().resolveNs(zone);
    const found = await Promise.all(names.slice(0, 4).map((n) => resolver().resolve4(n).catch(() => [] as string[])));
    return found.flat().filter(isPublicIp);
  };
  const servers = find();
  zones.set(zone, { until: Date.now() + 3_600_000, servers });
  servers.catch(() => zones.delete(zone));
  return servers;
}

export const liveMailDns: MailDns = {
  // A long record comes in pieces.
  txt: async (name) => (await resolver().resolveTxt(name).catch(orNone)).map((parts) => parts.join("")),
  a: async (name) => resolver().resolve4(name).catch(orNone),
  mx: async (name) => (await resolver().resolveMx(name).catch(orNone)).map((m) => ({ priority: m.priority, exchange: clean(m.exchange) })).filter((m) => m.exchange).sort((a, b) => a.priority - b.priority),
  ptr: async (ip) => (await resolver().reverse(ip).catch(orNone)).map(clean),
  async list(name, zone, own) {
    if (!own) return resolver().resolve4(name).catch(orNone);
    const servers = await serversOf(zone);
    if (!servers.length) throw new Error("No name servers");
    return resolver(servers).resolve4(name).catch(orNone);
  },
};
