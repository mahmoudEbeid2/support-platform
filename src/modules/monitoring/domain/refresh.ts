import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, isNull, ne } from "drizzle-orm";
import { db } from "@/core/db/client";
import { describeError, safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import type { JobError } from "@/core/jobs/schema";
import type { JobContext, JobResult } from "@/core/modules/types";
import { sites } from "@/core/sites/schema";
import { realProviderDeps, refreshProviders, type ProviderDeps } from "../providers/refresh";
import { domainInfo, siteCheckSettings } from "../schema";
import { planLookup, queryWhois, type Lookup, type LookupPlan, type WhoisQuery } from "./lookup";
import { NotRegisteredError, type DomainData } from "./parse";

export interface RefreshDeps extends ProviderDeps {
  get: Fetcher;
  whois: WhoisQuery;
  /** Between two questions to one server. */
  delayMs: number;
  now(): Date;
}

const realDeps: RefreshDeps = { ...realProviderDeps, get: safeFetch, whois: queryWhois, delayMs: 2_000, now: () => new Date() };

/** A server that fails this often in a row is left alone until the next run. */
const GIVE_UP = 3;

type SiteRef = { id: string; domain: string };

/** Asks the registries about every active site's domain, finds its other providers, and stores the answers. */
export async function refreshDomains({ workspaceId, siteId, signal }: JobContext, deps: RefreshDeps = realDeps): Promise<JobResult> {
  const all = await db
    .select({ id: sites.id, domain: sites.registrableDomain, siteDomain: sites.domain, url: sites.url, enabled: siteCheckSettings.enabled })
    .from(sites)
    .leftJoin(siteCheckSettings, and(eq(siteCheckSettings.siteId, sites.id), eq(siteCheckSettings.check, "domain")))
    .where(and(eq(sites.workspaceId, workspaceId), eq(sites.status, "active"), isNull(sites.archivedAt)))
    .orderBy(sites.registrableDomain, sites.domain);
  const on = all.filter((s) => s.enabled !== false);
  // Decided over all the sites, also when only one of them runs.
  const owners = new Map<string, string>();
  for (const s of on) if (!owners.has(s.domain) || s.siteDomain === s.domain) owners.set(s.domain, s.id);
  const rows = siteId ? on.filter((s) => s.id === siteId) : on;

  // Sites on subdomains of one domain need one question only.
  const byDomain = new Map<string, SiteRef[]>();
  for (const s of rows) byDomain.set(s.domain, [...(byDomain.get(s.domain) ?? []), s]);

  const errors: JobError[] = [];
  const answers = new Map<string, DomainData>();
  let processed = 0;
  const failed = async (domain: string, list: SiteRef[], message: string) => {
    errors.push({ siteId: list[0]!.id, message: `${domain}: ${message}` });
    for (const s of list) await saveFailure(workspaceId, s, message, deps.now());
  };

  const queues = new Map<string, { domain: string; list: SiteRef[]; plan: LookupPlan }[]>();
  for (const [domain, list] of byDomain) {
    signal.throwIfAborted();
    try {
      const plan = await planLookup(domain, deps);
      queues.set(plan.server, [...(queues.get(plan.server) ?? []), { domain, list, plan }]);
    } catch (err) {
      await failed(domain, list, describeError(err));
    }
  }

  await Promise.all(
    [...queues].map(async ([server, queue]) => {
      let bad = 0;
      for (const [i, { domain, list, plan }] of queue.entries()) {
        if (bad >= GIVE_UP) {
          await failed(domain, list, `Not checked: ${server} keeps failing`);
          continue;
        }
        // Slower after every error.
        if (i > 0) await sleep(deps.delayMs * 2 ** bad, undefined, { signal });
        try {
          const result = await plan.run(signal).catch(async (err) => {
            signal.throwIfAborted();
            if (err instanceof NotRegisteredError) throw err;
            await sleep(deps.delayMs * 2 ** (bad + 1), undefined, { signal });
            return plan.run(signal);
          });
          for (const s of list) await saveSuccess(workspaceId, s, result, deps.now());
          answers.set(domain, result.data);
          processed++;
          bad = 0;
        } catch (err) {
          signal.throwIfAborted();
          bad = err instanceof NotRegisteredError ? 0 : bad + 1;
          await failed(domain, list, describeError(err));
        }
      }
    }),
  );
  const list = rows.map((s) => ({ id: s.id, domain: s.domain, url: s.url, ownsDomain: owners.get(s.domain) === s.id }));
  errors.push(...(await refreshProviders(workspaceId, list, answers, deps, signal)));
  return { processed, errors };
}

async function saveSuccess(workspaceId: string, site: SiteRef, { data, raw, source }: Lookup, now: Date) {
  const { expiresAt, statuses, transferLocked, nameservers, registrar } = data;
  const values = { workspaceId, domain: site.domain, expiresAt, statuses, transferLocked, nameservers, registrar, source, raw, rawCachedAt: now, checkedAt: now, error: null };
  await db.transaction(async (tx) => {
    // The site moved to another domain: a date typed for the old one is wrong now.
    await tx.update(domainInfo).set({ manualExpiresAt: null }).where(and(eq(domainInfo.siteId, site.id), ne(domainInfo.domain, site.domain)));
    await tx.insert(domainInfo).values({ siteId: site.id, ...values }).onConflictDoUpdate({ target: domainInfo.siteId, set: values });
  });
}

/** Keeps the last good data. */
async function saveFailure(workspaceId: string, site: SiteRef, error: string, now: Date) {
  await db.transaction(async (tx) => {
    const [old] = await tx.select({ domain: domainInfo.domain }).from(domainInfo).where(eq(domainInfo.siteId, site.id));
    const reset = old && old.domain !== site.domain
      ? { domain: site.domain, expiresAt: null, manualExpiresAt: null, source: null, statuses: [], transferLocked: null, nameservers: [], registrar: null, raw: null, rawCachedAt: null }
      : {};
    const set = { ...reset, error: error.slice(0, 500), checkedAt: now };
    await tx.insert(domainInfo).values({ siteId: site.id, workspaceId, domain: site.domain, ...set }).onConflictDoUpdate({ target: domainInfo.siteId, set });
  });
}
