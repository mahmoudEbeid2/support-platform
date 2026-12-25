import { eq } from "drizzle-orm";
import { db } from "@/core/db/client";
import { safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import type { JobContext, JobResult, OnboardSteps } from "@/core/modules/types";
import { runHooks } from "@/core/modules/hooks";
import { sites } from "@/core/sites/schema";
import type { HourlyKey } from "./checks/meta";
import { findContactInfo } from "./contact/service";
import { hasValues, readProfile } from "./contact/run";
import { refreshDomains, type RefreshDeps } from "./domain/refresh";
import { runHourly } from "./hourly/run";
import type { HourlyDeps } from "./hourly/types";
import { accountNames } from "./providers/service";
import { contactProfiles, siteProviders, sslInfo } from "./schema";
import { runUptime, type UptimeDeps } from "./uptime";

/** Asked a moment ago, maybe for another site on the same domain: the registry isn't asked again. */
const REUSE_MS = 3_600_000;

export interface OnboardMonitoringDeps { uptime?: UptimeDeps; hourly?: HourlyDeps; domains?: RefreshDeps; get?: Fetcher }

/** The normal jobs, for one site and one part of the checklist. The core runs them silently. */
export function onboardSteps(deps: OnboardMonitoringDeps = {}): OnboardSteps {
  const siteOf = async (id: string) => (await db.select().from(sites).where(eq(sites.id, id)))[0]!;
  /** The errors of a job start with the domain, which the checklist doesn't need. */
  const check = async (ctx: Required<JobContext>, job: Promise<JobResult>) => {
    const { errors } = await job;
    if (!errors.length) return;
    const { domain, registrableDomain } = await siteOf(ctx.siteId);
    throw new Error(errors.map(({ message }) => [domain, registrableDomain].reduce((m, d) => (m.startsWith(d) ? m.slice(d.length).replace(/^[:,]\s*/, "") : m), message)).join(". "));
  };
  const hourly = (ctx: Required<JobContext>, ...only: HourlyKey[]) => check(ctx, runHourly(ctx, deps.hourly, only));
  return {
    site: (ctx) => check(ctx, runUptime(ctx, deps.uptime)),
    domain: async (ctx) => {
      await check(ctx, refreshDomains(ctx, deps.domains, { part: "registry", reuseMs: REUSE_MS }));
      await hourly(ctx, "domain");
    },
    dns: async (ctx) => {
      const [providers, records] = await Promise.allSettled([check(ctx, refreshDomains(ctx, deps.domains, { part: "providers" })), hourly(ctx, "dns_records")]);
      for (const r of [providers, records]) if (r.status === "rejected") throw r.reason;
    },
    ssl: async (ctx) => {
      await hourly(ctx, "ssl");
      const [ssl] = await db.select().from(sslInfo).where(eq(sslInfo.siteId, ctx.siteId));
      if (ssl && !ssl.validTo) throw new Error(ssl.error || "The server sent no certificate");
    },
    content: (ctx) => hourly(ctx, "sitemap", "woo", "noindex"),
    contact: async (ctx) => {
      const profile = await readProfile(db, ctx.siteId);
      // What someone wrote down is right. The pages are compared with that.
      if (profile && hasValues(profile)) return;
      const site = await siteOf(ctx.siteId);
      const get = deps.get ?? safeFetch;
      const { values } = await findContactInfo(site.url, (url, o) => get(url, { ...o, signal: ctx.signal }));
      const set = { suggested: Object.values(values).some((v) => v.length) ? values : null };
      await db.insert(contactProfiles).values({ siteId: site.id, workspaceId: site.workspaceId, ...set }).onConflictDoUpdate({ target: contactProfiles.siteId, set });
    },
    accounts: async (ctx) => {
      const [row] = await db.select().from(siteProviders).where(eq(siteProviders.siteId, ctx.siteId));
      const site = await siteOf(ctx.siteId);
      await db.transaction((tx) => runHooks(tx, site.workspaceId, "providersKnown", site, accountNames(row ?? null, site)));
    },
  };
}
