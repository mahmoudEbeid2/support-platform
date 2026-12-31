// Pure data: the settings page uses it too.

export interface PublicResolver {
  /** Who runs it: "Google". */
  name: string;
  /** Where it answers: "Turkey". "Worldwide" for the ones with servers everywhere. */
  place: string;
  ip: string;
}

/**
 * The public DNS servers we ask, in different places. This is the only list; a workspace can
 * have its own under Settings, Monitoring. Small providers close theirs now and then: one that
 * doesn't answer never counts against a site.
 */
export const RESOLVERS: PublicResolver[] = [
  { place: "Worldwide", name: "Google", ip: "8.8.8.8" },
  { place: "Worldwide", name: "Cloudflare", ip: "1.1.1.1" },
  { place: "Worldwide", name: "Quad9", ip: "9.9.9.9" },
  { place: "Worldwide", name: "OpenDNS", ip: "208.67.222.222" },
  { place: "Turkey", name: "Teknet", ip: "31.7.37.37" },
  { place: "Malaysia", name: "NTT Malaysia", ip: "203.78.194.179" },
  { place: "Malaysia", name: "TM", ip: "218.208.115.68" },
  { place: "Egypt", name: "Egyptian Universities Network", ip: "193.227.29.241" },
  { place: "Germany", name: "Deutsche Telekom", ip: "194.25.0.68" },
  { place: "USA", name: "Verisign", ip: "64.6.64.6" },
];
export const MAX_RESOLVERS = 20;

/** Ones that were on this list and stopped being useful, with the one that took their place. A workspace that saved the old list gets it too. */
const RETIRED: Record<string, string> = { "62.240.110.197": "193.227.29.241", "84.200.69.80": "194.25.0.68" };
export const withoutRetired = (list: PublicResolver[]) =>
  list.flatMap((r) => {
    const next = RETIRED[r.ip];
    if (!next) return [r];
    return list.some((x) => x.ip === next) ? [] : RESOLVERS.filter((x) => x.ip === next);
  });

/** For when port 53 is closed on the way. Only the big ones offer it in a form we read. */
export const DOH: Record<string, string> = { "8.8.8.8": "https://dns.google/resolve", "1.1.1.1": "https://cloudflare-dns.com/dns-query", "9.9.9.9": "https://dns.quad9.net:5053/dns-query" };

/** One on each line: "Turkey, Teknet, 31.7.37.37". */
export const resolverLines = (list: PublicResolver[]) => list.map((r) => `${r.place}, ${r.name}, ${r.ip}`).join("\n");
export const parseResolvers = (text: string) =>
  text.split("\n").map((l) => l.trim()).filter(Boolean).map((line) => {
    const parts = line.split(",").map((p) => p.trim());
    const ip = parts.pop() ?? "";
    return { place: parts[0] ?? "", name: parts.slice(1).join(", ") || parts[0] || ip, ip };
  });
