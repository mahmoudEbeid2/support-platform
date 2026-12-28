import { setTimeout as sleep } from "node:timers/promises";
import { and, desc, eq, gte, isNull, ne } from "drizzle-orm";
import { db } from "@/core/db/client";
import { describeError, safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import type { JobError } from "@/core/jobs/schema";
import type { JobContext, JobResult } from "@/core/modules/types";
import { sites } from "@/core/sites/schema";
import { realProviderDeps, refreshProviders, type ProviderDeps } from "../providers/refresh";
import { domainInfo, siteCheckSettings } from "../schema";
import { planLookup, queryWhois, readStored, type Lookup, type LookupPlan, type WhoisQuery } from "./lookup";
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

/** Two runs at the same time take turns at one server too. */
const free = new Map<string, number>();
export async function takeTurn(server: string, delayMs: number, signal: AbortSignal) {
  const at = Math.max(Date.now(), free.get(server) ?? 0);
  free.set(server, at + delayMs);
  if (at > Date.now()) await sleep(at - Date.now(), undefined, { signal });
}

/** An answer about this domain that isn't older than this, from any site of the workspace. */
async function recentAnswer(workspaceId: string, domain: string, since: Date): Promise<(Lookup & { at: Date }) | null> {
  const [row] = await db.select().from(domainInfo).where(and(eq(domainInfo.workspaceId, workspaceId), eq(domainInfo.domain, domain), isNull(domainInfo.error), gte(domainInfo.rawCachedAt, since))).orderBy(desc(domainInfo.rawCachedAt)).limit(1);
  if (!row?.raw || !row.rawCachedAt || (row.source !== "rdap" && row.source !== "whois")) return null;
  return { data: readStored(domain, { raw: row.raw, source: row.source }), raw: row.raw, source: row.source, at: row.rawCachedAt };
}

/**
 * For a new site, `part` is one half of the work, and the errors are those of that half.
 * Asks the registries about every active site's domain, finds its other providers, and stores the answers.
 */
export async function refreshDomains({ workspaceId, siteId, signal }: JobContext, deps: RefreshDeps = realDeps, o: { part?: "registry" | "providers"; reuseMs?: number } = {}): Promise<JobResult> {
  const all = await db
    .select({ id: sites.id, domain: sites.registrableDomain, siteDomain: sites.domain, url: sites.url, enabled: siteCheckSettings.enabled })
    .from(sites)
    .leftJoin(siteCheckSettings, and(eq(siteCheckSettings.siteId, sites.id), eq(siteCheckSettings.check, "domain")))
    .where(and(eq(sites.workspaceId, workspaceId), isNull(sites.archivedAt)))
    .orderBy(sites.registrableDomain, sites.domain);
  const on = all.filter((s) => s.enabled !== false);
  // Decided over all the sites, also when only one of them runs.
  const owners = new Map<string, string>();
  for (const s of on) if (!owners.has(s.domain) || s.siteDomain === s.domain) owners.set(s.domain, s.id);
  const rows = siteId ? on.filter((s) => s.id === siteId) : on;

  // Sites on subdomains of one domain need one question only.
  const byDomain = new Map<string, SiteRef[]>();
  if (o.part !== "providers") for (const s of rows) byDomain.set(s.domain, [...(byDomain.get(s.domain) ?? []), s]);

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
    const known = o.reuseMs ? await recentAnswer(workspaceId, domain, new Date(deps.now().getTime() - o.reuseMs)) : null;
    if (known) {
      for (const s of list) await saveSuccess(workspaceId, s, known, known.at);
      answers.set(domain, known.data);
      processed++;
      continue;
    }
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
        if (i > 0 && bad) await sleep(deps.delayMs * (2 ** bad - 1), undefined, { signal });
        await takeTurn(server, deps.delayMs, signal);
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
  // Without an answer there is nothing new about them.
  const found = o.part === "registry" && !answers.size ? [] : await refreshProviders(workspaceId, list, answers, deps, signal, { registryComes: o.part === "providers" });
  if (o.part !== "registry") errors.push(...found);
  return { processed: o.part === "providers" ? list.length : processed, errors };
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
