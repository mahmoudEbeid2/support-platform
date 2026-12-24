import { Resolver as DnsResolver } from "node:dns/promises";
import { distinct, dnsLine } from "../dns-values";
import { fail, pass, type Check, type Resolver } from "./types";

/** Asks the DNS server directly: `lookup` can't tell NXDOMAIN from a broken resolver. */
export const resolveHost: Resolver = async (host) => {
  const dns = new DnsResolver({ timeout: 3000, tries: 2 });
  const answers = await Promise.allSettled([dns.resolve4(host), dns.resolve6(host)]);
  const addresses = answers.flatMap((a) => (a.status === "fulfilled" ? a.value : []));
  if (addresses.length) return distinct(addresses);
  const errors = answers.flatMap((a) => (a.status === "rejected" ? [a.reason as NodeJS.ErrnoException] : []));
  // "No AAAA record" says less than the error of the A lookup.
  throw errors.find((e) => e.code !== "ENODATA") ?? errors[0] ?? new Error("No addresses");
};

const REASONS: Record<string, [string, string]> = {
  ENOTFOUND: ["NXDOMAIN", "the domain does not exist (NXDOMAIN)"],
  ESERVFAIL: ["SERVFAIL", "its DNS servers don't answer correctly (SERVFAIL)"],
  ENODATA: ["No address", "the domain has no A or AAAA record"],
};

export const dnsCheck: Check = {
  key: "dns",
  async run(site, { resolve }) {
    const host = new URL(site.url).hostname;
    try {
      return pass(dnsLine(await resolve(host)));
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? "";
      const reason = REASONS[code];
      if (reason) return fail(...reason);
      // Our own DNS server is the problem. The HTTP check decides.
      return pass(`Not confirmed: our DNS server didn't answer (${code || (err as Error).message})`);
    }
  },
};
