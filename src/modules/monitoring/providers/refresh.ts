import { Resolver } from "node:dns/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { and, eq } from "drizzle-orm";
import pLimit from "p-limit";
import { db } from "@/core/db/client";
import { emitEvent } from "@/core/events/service";
import { describeError, isPublicIp } from "@/core/http/safe-fetch";
import type { JobError } from "@/core/jobs/schema";
import { runHooks } from "@/core/modules/hooks";
import { sites } from "@/core/sites/schema";
import type { DomainData } from "../domain/parse";
import { distinct } from "../dns-values";
import { liveRecords, type DnsRecords } from "../hourly/dns-records";
import { domainInfo, siteProviders } from "../schema";
import { askIp, cachedIp, ipServer, liveAsn, type IpDeps } from "./ip";
import { accountNames } from "./service";
import { dnsName, emailName, hostOf, registrarName, sameName, type IpOwner } from "@/core/providers/providers";

export interface ProviderRecords extends DnsRecords {
  aaaa(host: string): Promise<string[]>;
  ns(domain: string): Promise<string[]>;
  /** The name a server gives itself. */
  ptr?(ip: string): Promise<string[]>;
}

const resolver = () => new Resolver({ timeout: 3000, tries: 2 });
export const liveProviderRecords: ProviderRecords = {
  ...liveRecords,
  aaaa: async (host) => distinct(await resolver().resolve6(host)).sort(),
  ns: async (domain) => distinct((await resolver().resolveNs(domain)).map((h) => h.toLowerCase().replace(/\.$/, ""))).sort(),
  ptr: async (ip) => (await resolver().reverse(ip)).map((h) => h.toLowerCase().replace(/\.$/, "")),
};

export interface ProviderDeps extends IpDeps {
  records: ProviderRecords;
  /** Between two questions to a registry, and before believing a change. */
  delayMs: number;
}
export const realProviderDeps = { records: liveProviderRecords, asn: liveAsn };

export interface ProviderSite {
  id: string;
  /** Registrable domain. */
  domain: string;
  url: string;
  /** One site stands for its domain, so a change is told once. */
  ownsDomain: boolean;
}

const CONCURRENCY = 5;
/** A registry that fails this often in a row is left alone until the next run. */
const GIVE_UP = 3;

type Row = typeof siteProviders.$inferSelect;
interface Seen {
  registrar?: Pick<DomainData, "registrar" | "registrarId" | "registrarUrl" | "reseller">;
  nameservers?: string[];
  mx?: string[];
  hosting?: { ip: string; owner: IpOwner };
  error: string | null;
}

/** A failed lookup is not a change. */
const quiet = <T>(p: Promise<T>) => p.catch(() => undefined);

/** Finds out who runs what for each site, stores it, and tells about changes. */
export async function refreshProviders(
  workspaceId: string,
  list: ProviderSite[],
  registry: Map<string, DomainData>,
  deps: ProviderDeps,
  signal: AbortSignal,
  /** The registry is being asked at the same time, and its answer about the name servers wins. */
  o: { registryComes?: boolean } = {},
): Promise<JobError[]> {
  const errors: JobError[] = [];
  const ownerOf = ipLookup(deps, signal);
  const limit = pLimit(CONCURRENCY);
  await Promise.all(
    list.map((site) =>
      limit(async () => {
        signal.throwIfAborted();
        try {
          const seen = await look(site, registry.get(site.domain), deps, ownerOf, signal);
          signal.throwIfAborted();
          await save(workspaceId, site, seen, deps.now(), o.registryComes);
          if (seen.error) errors.push({ siteId: site.id, message: `${new URL(site.url).hostname}, hosting: ${seen.error}` });
        } catch (err) {
          signal.throwIfAborted();
          errors.push({ siteId: site.id, message: `${site.domain}, providers: ${describeError(err)}` });
        }
      }),
    ),
  );
  return errors;
}

/** One question at a time, and one per address: many sites share a server. */
function ipLookup(deps: ProviderDeps, signal: AbortSignal) {
  const asked = new Map<string, Promise<IpOwner>>();
  const bad = new Map<string, number>();
  const oneByOne = pLimit(1);
  let first = true;
  const lookup = async (ip: string) => {
    const cached = await cachedIp(ip, deps.now());
    if (cached?.fresh) return cached.owner;
    return oneByOne(async () => {
      signal.throwIfAborted();
      const server = await ipServer(ip, deps.get);
      const failures = bad.get(server) ?? 0;
      if (failures >= GIVE_UP) throw new Error(`Not checked: ${new URL(server).host} keeps failing`);
      if (!first) await sleep(deps.delayMs, undefined, { signal });
      first = false;
      try {
        const owner = await askIp(ip, server, deps, signal);
        bad.delete(server);
        return owner;
      } catch (err) {
        signal.throwIfAborted();
        bad.set(server, failures + 1);
        // Old, but still the best we know.
        if (cached) return cached.owner;
        throw err;
      }
    });
  };
  return (ip: string) => {
    const running = asked.get(ip) ?? Promise.all([lookup(ip), quiet(deps.records.ptr?.(ip) ?? Promise.resolve([]))]).then(([owner, names]): IpOwner => ({ ...owner, ip, server: names?.[0] ?? null }));
    asked.set(ip, running);
    return running;
  };
}

async function addresses(host: string, records: ProviderRecords) {
  const v4 = await quiet(records.a(host));
  const all = v4?.length ? v4 : await quiet(records.aaaa(host));
  return all?.filter(isPublicIp) ?? [];
}

async function look(site: ProviderSite, info: DomainData | undefined, deps: ProviderDeps, ownerOf: (ip: string) => Promise<IpOwner>, signal: AbortSignal): Promise<Seen> {
  const { records } = deps;
  const host = new URL(site.url).hostname;
  const [row] = await db.select().from(siteProviders).where(eq(siteProviders.siteId, site.id));
  const oldIp = row?.host === host ? row.hostingIp : null;
  const oldMx = row?.domain === site.domain ? row.emailRaw : null;

  const [ips, ns, firstMx] = await Promise.all([
    addresses(host, records),
    info?.nameservers.length ? info.nameservers : quiet(records.ns(site.domain)),
    quiet(records.mx(site.domain)),
  ]);
  // A site with several addresses keeps the one we know, so their order can't look like a move.
  let ip = oldIp && ips.includes(oldIp) ? oldIp : ips[0];
  let mx = firstMx;
  const name = (list: string[]) => emailName(list, site.domain);
  const moved = Boolean(oldIp && ip && ip !== oldIp);
  const newMail = Boolean(oldMx && mx && name(mx) !== name(oldMx));
  if (moved || newMail) {
    // Ask twice before we say that something changed.
    await sleep(deps.delayMs, undefined, { signal });
    if (moved && !(await addresses(host, records)).includes(ip!)) ip = undefined;
    if (newMail) {
      const again = await quiet(records.mx(site.domain));
      if (!again || name(again) !== name(mx!)) mx = undefined;
    }
  }
  const seen: Seen = { registrar: info, nameservers: ns, mx, error: null };
  if (ip) {
    try {
      seen.hosting = { ip, owner: await ownerOf(ip) };
    } catch (err) {
      signal.throwIfAborted();
      seen.error = describeError(err).slice(0, 500);
    }
  }
  return seen;
}

const FORGET_DOMAIN = {
  registrar: null, registrarRaw: null, registrarIanaId: null, registrarUrl: null, reseller: null, resellerRaw: null, dnsProvider: null, dnsRaw: null, emailProvider: null, emailRaw: null,
};
const FORGET_HOST = { hostingOrg: null, hostingRaw: null, hostingIp: null, hostingAsn: null, hostingCountry: null, behindProxy: false };

async function save(workspaceId: string, site: ProviderSite, seen: Seen, now: Date, registryComes = false) {
  const host = new URL(site.url).hostname;
  await db.transaction(async (tx) => {
    // Edited while we were looking: this answer is about the old address.
    const [live] = await tx.select().from(sites).where(and(eq(sites.id, site.id), eq(sites.registrableDomain, site.domain), eq(sites.url, site.url)));
    if (!live) return;
    await tx.insert(siteProviders).values({ siteId: site.id, workspaceId, domain: site.domain, host }).onConflictDoNothing();
    const [row] = await tx.select().from(siteProviders).where(eq(siteProviders.siteId, site.id)).for("update");
    const old: Row = {
      ...row!,
      ...(row!.domain !== site.domain && FORGET_DOMAIN),
      ...(row!.host !== host && FORGET_HOST),
    };
    // Without the values typed by hand: those are for people to change.
    const next: Partial<Row> = {
      ...(row!.domain !== site.domain && FORGET_DOMAIN),
      ...(row!.host !== host && FORGET_HOST),
      domain: site.domain, host, error: seen.error, checkedAt: now,
    };
    const change = (type: string, from: string, to: string, about: string, extra = {}) =>
      emitEvent(tx, {
        workspaceId, siteId: site.id, module: "monitoring", type: `monitoring.${type}`,
        dedupeKey: `${type}:${site.id}:${now.toISOString()}`,
        payload: { from, to, about, ...extra },
      });

    const { registrar, mx, hosting } = seen;
    const [known] = registryComes ? await tx.select({ list: domainInfo.nameservers }).from(domainInfo).where(and(eq(domainInfo.siteId, site.id), eq(domainInfo.domain, site.domain))) : [];
    const nameservers = known?.list.length ? known.list : seen.nameservers;
    // An answer without a registrar says nothing.
    if (registrar?.registrar) {
      const to = registrarName(registrar.registrar);
      Object.assign(next, { registrar: to, registrarRaw: registrar.registrar, registrarIanaId: registrar.registrarId, registrarUrl: registrar.registrarUrl });
      if (old.registrarRaw && site.ownsDomain) {
        // With today's names, so a new line in `providers.ts` isn't a transfer.
        const from = registrarName(old.registrarRaw);
        const sameId = old.registrarIanaId !== null && old.registrarIanaId === registrar.registrarId;
        if (!sameId && !sameName(from, to)) await change("registrar_changed", from, to, site.domain);
      }
      // With another registrar, the old reseller is wrong too.
      if (registrar.reseller === undefined && old.registrar && !sameName(old.registrar, to)) Object.assign(next, { reseller: null, resellerRaw: null });
    }
    if (registrar && registrar.reseller !== undefined) {
      Object.assign(next, { reseller: registrar.reseller && registrarName(registrar.reseller), resellerRaw: registrar.reseller });
    }
    if (nameservers?.length) Object.assign(next, { dnsProvider: dnsName(nameservers, site.domain), dnsRaw: nameservers });
    if (mx) {
      const to = emailName(mx, site.domain);
      Object.assign(next, { emailProvider: to, emailRaw: mx });
      if (old.emailRaw && site.ownsDomain) {
        const from = emailName(old.emailRaw, site.domain);
        if (from !== to) await change("email_provider_changed", from, to, site.domain);
      }
    }
    const found = hosting && hostOf(hosting.owner);
    if (found) {
      const { ip, owner } = hosting;
      Object.assign(next, {
        hostingOrg: found.name, hostingRaw: owner.org ?? owner.asName ?? owner.network, hostingIp: ip,
        hostingAsn: owner.asn, hostingCountry: owner.country, behindProxy: found.proxy,
      });
      // The same address with another owner on paper is not a move.
      if (old.hostingOrg && old.hostingIp !== ip && !sameName(old.hostingOrg, found.name)) {
        await change("hosting_changed", old.hostingOrg, found.name, host, { fromProxy: old.behindProxy, toProxy: found.proxy });
      }
    }
    await tx.update(siteProviders).set(next).where(eq(siteProviders.siteId, site.id));
    if (!live.archivedAt) await runHooks(tx, workspaceId, "providersKnown", live, accountNames({ ...old, ...next, ...(registryComes && !known?.list.length && { dnsProvider: null }) }, live));
  });
}
