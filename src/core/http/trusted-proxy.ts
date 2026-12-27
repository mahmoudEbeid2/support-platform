import type { IncomingHttpHeaders } from "node:http";
import { BlockList, isIP } from "node:net";
import type { networkInterfaces } from "node:os";

/** Everything a proxy says about the visitor. Anyone can send these too. */
const FROM_PROXY = ["x-forwarded-for", "x-forwarded-host", "x-forwarded-proto", "x-forwarded-port", "x-real-ip", "forwarded"];

/**
 * Who may tell us the address of a visitor: `setting` (TRUSTED_PROXIES), or else the networks
 * this container is on. Traefik or Caddy is there too, and no port is open to anyone else.
 */
export function trustedProxies(setting: string | undefined, interfaces: ReturnType<typeof networkInterfaces>) {
  const own = Object.values(interfaces).flatMap((list) => (list ?? []).flatMap((i) => (i.internal || !i.cidr ? [] : [i.cidr])));
  const named = setting?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
  const list = new BlockList();
  for (const entry of named.length ? named : own) {
    const [address, bits, ...rest] = entry.split("/");
    const version = isIP(address!);
    const max = version === 4 ? 32 : 128;
    const prefix = bits === undefined ? max : /^\d+$/.test(bits) ? Number(bits) : NaN;
    if (!version || rest.length || !(prefix <= max)) throw new Error(`TRUSTED_PROXIES: "${entry}" is not an address or a network like 172.18.0.0/16`);
    list.addSubnet(address!, prefix, version === 4 ? "ipv4" : "ipv6");
  }
  return list;
}

const plain = (address: string) => address.replace(/^::ffff:(?=\d+\.)/i, "");

/** Takes these headers out of a request that doesn't come from a proxy we trust. Next.js then fills in the address of the connection. */
export function dropForgedHeaders(headers: IncomingHttpHeaders, peer: string | undefined, trusted: BlockList) {
  const from = plain(peer ?? "");
  const version = isIP(from);
  if (version && trusted.check(from, version === 4 ? "ipv4" : "ipv6")) return;
  for (const name of FROM_PROXY) delete headers[name];
}
