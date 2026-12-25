import { and, eq, inArray, isNull, or } from "drizzle-orm";
import pLimit from "p-limit";
import { db } from "@/core/db/client";
import { safeFetch, type FetchResult } from "@/core/http/safe-fetch";
import type { JobError } from "@/core/jobs/schema";
import type { JobContext, JobResult } from "@/core/modules/types";
import { getSettings } from "@/core/settings/service";
import { refreshIconIfDue } from "@/core/sites/icons";
import { sites } from "@/core/sites/schema";
import { blockedReason } from "../checks/http";
import type { HourlyKey } from "../checks/meta";
import { isActive, mergeConfig, type MonitoringSettings } from "../config";
import { applyExpiry, renewalItem } from "../expiry";
import { syncProblem } from "../problems";
import { renewals, siteCheckSettings, siteState } from "../schema";
import { dnsRecordsCheck, domainCheck, liveRecords } from "./dns-records";
import { noindexCheck } from "./noindex";
import { sitemapCheck } from "./sitemap";
import { inspectTls, sslCheck } from "./ssl";
import { wooCheck } from "./woo";
import { wpUpdates } from "./wp-versions";
import type { Apply, HourlyCheck, HourlyDeps, HourlySite } from "./types";

const realDeps: HourlyDeps = { get: safeFetch, inspectTls, records: liveRecords, now: () => new Date(), confirmDelayMs: 5_000 };
const CHECKS: HourlyCheck[] = [domainCheck, dnsRecordsCheck, sslCheck, sitemapCheck, wooCheck, noindexCheck];
/** These checks do more work per site than the uptime ones, and nobody waits for them. */
const CONCURRENCY = 5;

/** The slow checks: expiry dates, certificates, DNS and content. `only`: some of them, for a new site. */
export async function runHourly({ workspaceId, siteId, signal }: JobContext, deps: HourlyDeps = realDeps, only?: HourlyKey[]): Promise<JobResult> {
  const settings = await getSettings<MonitoringSettings>(db, workspaceId, "monitoring");
  const all = await db
    .select({
      id: sites.id, workspaceId: sites.workspaceId, domain: sites.domain, registrableDomain: sites.registrableDomain,
      url: sites.url, hasWoocommerce: sites.hasWoocommerce, sitemapUrl: sites.sitemapUrl,
    })
    .from(sites)
    .where(and(eq(sites.workspaceId, workspaceId), isNull(sites.archivedAt)))
    .orderBy(sites.domain);
  // Decided over all the sites, also when only one of them runs.
  const owners = new Map<string, string>();
  for (const s of all) if (!owners.has(s.registrableDomain) || s.domain === s.registrableDomain) owners.set(s.registrableDomain, s.id);
  const targets = siteId ? all.filter((s) => s.id === siteId) : all;
  const rows = targets.length
    ? await db.select().from(siteCheckSettings).where(inArray(siteCheckSettings.siteId, targets.map((s) => s.id)))
    : [];

  const errors: JobError[] = [];
  let processed = 0;
  const limit = pLimit(CONCURRENCY);
  await Promise.all(
    targets.map((site) =>
      limit(async () => {
        signal.throwIfAborted();
        const own = rows.filter((r) => r.siteId === site.id);
        const config = mergeConfig(settings, own);
        let page: Promise<FetchResult | null> | undefined;
        const home = () => (page ??= loadHome(site, deps, config.timeoutSeconds * 1000, signal));
        const ctx = { ...deps, signal, settings, config, home, ownsDomain: owners.get(site.registrableDomain) === site.id };
        let failed = false;
        const attempt = async (name: string, fn: () => Promise<void>) => {
          try {
            await fn();
          } catch (err) {
            signal.throwIfAborted();
            failed = true;
            errors.push({ siteId: site.id, message: `${site.domain}, ${name}: ${(err as Error).message}` });
          }
        };
        // One broken check must not hide the result of the others.
        for (const check of CHECKS.filter((c) => !only || only.includes(c.key))) {
          await attempt(check.key, async () => {
            const on = isActive(check.key, own, config) && (check.key !== "woo" || site.hasWoocommerce);
            const apply: Apply | null = on
              ? await check.collect(site, ctx)
              : async (tx, now) => {
                  for (const kind of check.kinds) await syncProblem(tx, site, kind, null, now, { silent: true });
                };
            signal.throwIfAborted();
            if (apply) await save(site, apply, deps.now());
          });
        }
        // Without its homepage nothing about the content was read, and here someone waits for it.
        const content = !only || only.includes("sitemap");
        if (only && content) await attempt("homepage", async () => { if (!(await home())) throw new Error("it doesn't answer us now, so we couldn't read the pages"); });
        if (content) await attempt("WordPress versions", async () => {
          const apply = await wpUpdates(site, ctx);
          signal.throwIfAborted();
          if (apply) await save(site, apply, deps.now());
        });
        if (!only) await attempt("icon", () => refreshIconIfDue(site, { get: deps.get, home, now: deps.now() }));
        if (!failed) processed++;
      }),
    ),
  );

  if (!only) processed += await checkManualRenewals(workspaceId, siteId, settings, deps.now(), errors);
  return { processed, errors };
}

/** The uptime job reports a homepage that fails. Here it only means: don't judge the content. */
async function loadHome(site: HourlySite, { get }: HourlyDeps, timeoutMs: number, signal: AbortSignal) {
  try {
    const page = await get(site.url, { timeoutMs, signal });
    return page.status >= 400 || blockedReason(page) ? null : page;
  } catch {
    signal.throwIfAborted();
    return null;
  }
}

/** One transaction per site and check, in line with the uptime job's changes to the same site. */
async function save(site: HourlySite, apply: Apply, now: Date) {
  await db.transaction(async (tx) => {
    const [live] = await tx
      .select({ id: sites.id })
      .from(sites)
      .where(and(eq(sites.id, site.id), isNull(sites.archivedAt)));
    if (!live) return;
    await tx.insert(siteState).values({ siteId: site.id, workspaceId: site.workspaceId }).onConflictDoNothing();
    await tx.select({ id: siteState.siteId }).from(siteState).where(eq(siteState.siteId, site.id)).for("update");
    await apply(tx, now);
  });
}

async function checkManualRenewals(workspaceId: string, siteId: string | undefined, settings: MonitoringSettings, now: Date, errors: JobError[]) {
  // A site that isn't live still has to be paid for. An archived one doesn't.
  const list = await db
    .select({ renewal: renewals })
    .from(renewals)
    .leftJoin(sites, eq(sites.id, renewals.siteId))
    .where(
      and(
        eq(renewals.workspaceId, workspaceId),
        isNull(renewals.archivedAt),
        or(isNull(renewals.siteId), isNull(sites.archivedAt)),
        siteId ? eq(renewals.siteId, siteId) : undefined,
      ),
    );
  let done = 0;
  for (const { renewal: r } of list) {
    try {
      await db.transaction((tx) => applyExpiry(tx, renewalItem(r, settings.expiryDays), now));
      done++;
    } catch (err) {
      errors.push({ siteId: r.siteId ?? undefined, message: `Renewal ${r.name}: ${(err as Error).message}` });
    }
  }
  return done;
}
