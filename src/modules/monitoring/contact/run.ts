import { and, eq, inArray, isNull } from "drizzle-orm";
import pLimit from "p-limit";
import { db, type Tx } from "@/core/db/client";
import { safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import type { JobError } from "@/core/jobs/schema";
import type { JobContext, JobResult } from "@/core/modules/types";
import { sites } from "@/core/sites/schema";
import { blockedReason } from "../checks/http";
import { MAX_FINDINGS, pageName } from "@/core/pages/findings";
import type { SitemapSnapshot } from "../hourly/sitemap";
import { readSnapshot, saveSnapshot, syncProblem } from "../problems";
import { contactProfiles, siteCheckSettings, siteState } from "../schema";
import { compareContacts, idOf, mismatchText, type ContactData, type Profile } from "./compare";
import { crawlContacts } from "./crawl";
import type { ContactSummary } from "./kinds";

type SiteRef = { id: string; workspaceId: string };
export interface ContactDeps { get: Fetcher; now(): Date; pauseMs?: number }

export const hasValues = (p: Profile) => Object.values(p.values).some((v) => v.length > 0);

export async function readProfile(ex: Pick<Tx, "select">, siteId: string): Promise<Profile | null> {
  const [row] = await ex.select().from(contactProfiles).where(eq(contactProfiles.siteId, siteId));
  return row ? { values: { email: row.emails, phone: row.phones, whatsapp: row.whatsapp, address: row.address ? [row.address] : [], social: row.social }, ignored: row.ignored, suggested: row.suggested } : null;
}

/** What was seen, next to what is right now. Also after someone changed what is right. */
export async function judgeContacts(tx: Tx, site: SiteRef, data: ContactData, now: Date, takenAt = now) {
  // The hourly checks write under the same lock.
  await tx.insert(siteState).values({ siteId: site.id, workspaceId: site.workspaceId }).onConflictDoNothing();
  await tx.select({ id: siteState.siteId }).from(siteState).where(eq(siteState.siteId, site.id)).for("update");
  const profile = await readProfile(tx, site.id);
  const [own] = await tx.select({ on: siteCheckSettings.enabled }).from(siteCheckSettings).where(and(eq(siteCheckSettings.siteId, site.id), eq(siteCheckSettings.check, "contact")));
  if (!profile || !hasValues(profile) || own?.on === false) return syncProblem(tx, site, "contact", null, now, { silent: true });
  const { summary, findings } = compareContacts(data, profile);
  const last = await readSnapshot<ContactData, ContactSummary>(tx, site.id, "contact");
  const known = new Set((last?.summary.mismatches ?? []).map(idOf));
  await syncProblem(tx, site, "contact", findings.length ? {
    cause: mismatchText(summary),
    lines: summary.mismatches.slice(0, 5).map((m) => `${m.value} on ${m.pages} page${m.pages === 1 ? "" : "s"}, expected ${m.expected}`),
    pages: findings.slice(0, MAX_FINDINGS), pagesTotal: findings.length,
    // More pages with the same wrong value are not news.
    news: summary.mismatches.some((m) => !known.has(idOf(m))),
  } : null, now);
  await saveSnapshot(tx, site, "contact", takenAt, { data, summary });
}

/** Once a day: reads the pages of every site that has its contact info written down. */
export async function runContacts({ workspaceId, siteId, signal }: JobContext, { get, now, pauseMs }: ContactDeps = { get: safeFetch, now: () => new Date() }): Promise<JobResult> {
  const rows = await db.select({ id: sites.id, workspaceId: sites.workspaceId, domain: sites.domain, url: sites.url }).from(contactProfiles).innerJoin(sites, eq(sites.id, contactProfiles.siteId))
    .where(and(eq(sites.workspaceId, workspaceId), isNull(sites.archivedAt), siteId ? eq(sites.id, siteId) : undefined)).orderBy(sites.domain);
  const off = rows.length ? await db.select({ id: siteCheckSettings.siteId }).from(siteCheckSettings).where(and(inArray(siteCheckSettings.siteId, rows.map((r) => r.id)), eq(siteCheckSettings.check, "contact"), eq(siteCheckSettings.enabled, false))) : [];
  const errors: JobError[] = [];
  let processed = 0;
  const limit = pLimit(4);
  await Promise.all(rows.map((site) => limit(async () => {
    signal.throwIfAborted();
    try {
      if (off.some((o) => o.id === site.id)) return await db.transaction((tx) => syncProblem(tx, site, "contact", null, now(), { silent: true }));
      const profile = await readProfile(db, site.id);
      if (!profile || !hasValues(profile)) return;
      const home = await get(site.url, { signal, timeoutMs: 20_000 }).catch(() => null);
      // The uptime check says it when the homepage fails.
      if (!home || home.status >= 400 || blockedReason(home)) return;
      const [map, last] = await Promise.all([readSnapshot<SitemapSnapshot, object>(db, site.id, "sitemap"), readSnapshot<ContactData, ContactSummary>(db, site.id, "contact")]);
      const data = await crawlContacts(home, site.url, map?.data.urls ?? [], {
        get, signal, pauseMs, last: last?.data,
        onUnreadable: (url, err) => void errors.push({ siteId: site.id, message: `${site.domain}, ${pageName(url)}: ${err.message}` }),
      });
      if (!data) return void errors.push({ siteId: site.id, message: `${site.domain}: too many pages didn't answer, so the contact info wasn't judged` });
      await db.transaction(async (tx) => {
        const [live] = await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.id, site.id), isNull(sites.archivedAt)));
        if (live) await judgeContacts(tx, site, data, now());
      });
      processed++;
    } catch (err) {
      signal.throwIfAborted();
      errors.push({ siteId: site.id, message: `${site.domain}: ${(err as Error).message}` });
    }
  })));
  return { processed, errors };
}
