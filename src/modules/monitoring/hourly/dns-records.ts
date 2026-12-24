import { Resolver } from "node:dns/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { eq } from "drizzle-orm";
import type { Tx } from "@/core/db/client";
import { isBadStatus } from "../domain/parse";
import { applyExpiry, effectiveExpiry } from "../expiry";
import { renewAt } from "../providers/service";
import { readBaseline, readSnapshot, saveBaseline, saveSnapshot, syncProblem, type Problem } from "../problems";
import { domainInfo } from "../schema";
import type { HourlyCheck, HourlySite } from "./types";

export interface DnsRecords {
  a(host: string): Promise<string[]>;
  /** "10 mail.example.com" */
  mx(domain: string): Promise<string[]>;
}

const resolver = () => new Resolver({ timeout: 3000, tries: 2 });
/** No record is an answer too: the client's email may have just disappeared. */
const orNone = (err: NodeJS.ErrnoException) => {
  if (err.code === "ENODATA") return [];
  throw err;
};
/** Some resolvers repeat a record. */
export const distinct = (list: string[]) => [...new Set(list)];
export const liveRecords: DnsRecords = {
  a: async (host) => distinct(await resolver().resolve4(host).catch(orNone)).sort(),
  mx: async (domain) =>
    distinct((await resolver().resolveMx(domain).catch(orNone)).map((r) => `${r.priority} ${r.exchange.toLowerCase().replace(/\.$/, "")}`)).sort(),
};

/** Baseline and snapshot of kind `dns`. A missing field was never seen. */
export interface DnsData {
  host?: string;
  domain?: string;
  a?: string[];
  mx?: string[];
  ns?: string[];
  locked?: boolean;
}

const same = (a: string[], b: string[]) => a.length === b.length && a.every((v, i) => v === b[i]);
const show = (list: string[]) => list.join(", ") || "none";

/** Compares what was seen with the baseline. The first value becomes the baseline. */
async function compare(tx: Tx, site: HourlySite, found: DnsData, now: Date) {
  const seen: DnsData = { ...found, ...(found.a && { a: distinct(found.a) }), ...(found.mx && { mx: distinct(found.mx) }) };
  const base = (await readBaseline<DnsData>(tx, site.id, "dns"))?.data ?? {};
  const next: DnsData = { ...base };
  // The site was edited: its old records mean nothing.
  if (seen.host && base.host !== seen.host) Object.assign(next, { host: seen.host, a: undefined });
  if (seen.domain && base.domain !== seen.domain) {
    Object.assign(next, { domain: seen.domain, mx: undefined, ns: undefined, locked: undefined });
  }
  const list = async (field: "a" | "mx" | "ns", kind: string, hint: string) => {
    const current = seen[field];
    if (!current) return;
    // Older baselines can hold repeated records. That isn't a change.
    const normal = (next[field] = distinct(next[field] ?? current));
    const problem: Problem | null = same(normal, current)
      ? null
      : { cause: `changed: ${show(normal)} → ${show(current)}`, lines: [hint], accept: "dns" };
    await syncProblem(tx, site, kind, problem, now);
  };
  await list("a", "dns_a", "The site may have moved to another server.");
  await list("mx", "dns_mx", "The client's email is at risk if this wasn't planned.");
  await list("ns", "domain_ns", "Another DNS provider controls the domain now.");
  if (seen.locked !== undefined) {
    // A lock that was added is good news, so it becomes the normal state.
    if (next.locked === undefined || seen.locked) next.locked = seen.locked;
    const removed = next.locked && !seen.locked;
    await syncProblem(tx, site, "domain_lock", removed ? { cause: "the transfer lock was removed", lines: ["The domain can be moved to another registrar."], accept: "dns" } : null, now);
  }
  if (JSON.stringify(next) !== JSON.stringify(base)) await saveBaseline(tx, site, "dns", next, now);
  const snapshot = await readSnapshot<DnsData, object>(tx, site.id, "dns");
  await saveSnapshot(tx, site, "dns", now, { data: { ...snapshot?.data, ...seen } });
}

/** A failed lookup is not a change. */
const quiet = <T>(p: Promise<T>) => p.catch(() => undefined);

export const dnsRecordsCheck: HourlyCheck = {
  key: "dns_records",
  kinds: ["dns_a", "dns_mx"],
  async collect(site, { records, confirmDelayMs, signal, ownsDomain }) {
    const host = new URL(site.url).hostname;
    const ask = async () => ({
      a: await quiet(records.a(host)),
      mx: ownsDomain ? await quiet(records.mx(site.registrableDomain)) : undefined,
    });
    const first = await ask();
    await sleep(confirmDelayMs, undefined, { signal });
    const second = await ask();
    // Servers with rotating addresses answer differently every time. That isn't a move.
    const stable = (x?: string[], y?: string[]) => (x && y && same(x, y) ? x : undefined);
    const a = stable(first.a, second.a);
    const mx = stable(first.mx, second.mx);
    return async (tx, now) => {
      if (!ownsDomain) await syncProblem(tx, site, "dns_mx", null, now, { silent: true });
      await compare(tx, site, { ...(a && { host, a }), ...(mx && { domain: site.registrableDomain, mx }) }, now);
    };
  },
};

/** Reads what the daily lookup stored. Never asks a registry itself. */
export const domainCheck: HourlyCheck = {
  key: "domain",
  kinds: ["domain_status", "domain_lock", "domain_ns", "expiry_domain"],
  async collect(site, { ownsDomain, settings }) {
    return async (tx, now) => {
      if (!ownsDomain) {
        for (const kind of this.kinds) await syncProblem(tx, site, kind, null, now, { silent: true });
        return;
      }
      const [info] = await tx.select().from(domainInfo).where(eq(domainInfo.siteId, site.id));
      if (!info || info.domain !== site.registrableDomain) return;
      const expiry = effectiveExpiry(info);
      if (expiry) {
        await applyExpiry(tx, {
          workspaceId: site.workspaceId, kind: "domain", id: site.registrableDomain, siteId: site.id,
          name: site.registrableDomain, ...expiry, thresholds: settings.expiryDays, renewAt: await renewAt(tx, site),
        }, now);
      }
      if (!info.rawCachedAt) return;
      const bad = info.statuses.filter(isBadStatus);
      await syncProblem(tx, site, "domain_status", bad.length
        ? { cause: `the registry status is ${bad.join(", ")}`, lines: ["The site and its email stop working while this lasts. Contact the registrar now."] }
        : null, now);
      await compare(tx, site, {
        domain: site.registrableDomain,
        ...(info.nameservers.length && { ns: info.nameservers }),
        ...(info.transferLocked !== null && { locked: info.transferLocked }),
      }, now);
    };
  },
};
