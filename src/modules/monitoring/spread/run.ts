import { and, eq, inArray, isNull } from "drizzle-orm";
import pLimit from "p-limit";
import { db, type Tx } from "@/core/db/client";
import { emitEvent } from "@/core/events/service";
import type { JobError } from "@/core/jobs/schema";
import type { JobContext, JobResult } from "@/core/modules/types";
import { getSettings } from "@/core/settings/service";
import { sites } from "@/core/sites/schema";
import type { MonitoringSettings } from "../config";
import type { DnsData } from "../hourly/dns-records";
import { syncProblem } from "../problems";
import { baselines, dnsSpread, siteCheckSettings, siteState, snapshots } from "../schema";
import { agrees, type Ask, liveAsk, lookAround } from "./look";
import { withoutRetired } from "./resolvers";
import { spreadCounts, SPREAD_HOURS, type SpreadResult } from "./words";

/** Once a day, or every hour while a change is on its way. */
const DAILY_MS = 23 * 3_600_000;
const CONCURRENCY = 4;
type Site = Pick<typeof sites.$inferSelect, "id" | "workspaceId" | "url" | "domain" | "registrableDomain">;
type Row = typeof dnsSpread.$inferSelect;

/** The addresses the site should have, of its first name. */
const mainOf = (r: SpreadResult) => { const e = r.expected[0]; return e ? (e.a.length ? e.a : e.cname) : []; };

const normalOf = async (siteId: string) => {
  const [base] = await db.select({ data: baselines.data }).from(baselines).where(and(eq(baselines.siteId, siteId), eq(baselines.kind, "dns")));
  return (base?.data ?? {}) as DnsData;
};

/** Looks at one site now, and writes down what it means. */
export async function checkSpread(site: Site, o: { settings: MonitoringSettings; more?: boolean; now?: Date }, ask: Ask = liveAsk()): Promise<Row> {
  const [normal, [before]] = await Promise.all([normalOf(site.id), db.select().from(dnsSpread).where(eq(dnsSpread.siteId, site.id))]);
  const host = new URL(site.url).hostname;
  const baseline = normal.host === host ? (normal.a ?? []) : [];
  const result = await lookAround(site, { resolvers: withoutRetired(o.settings.dnsResolvers), baseline, fine: before?.fine ?? [], more: o.more }, ask);
  const now = o.now ?? new Date();
  return db.transaction(async (tx) => {
    // In line with the hourly checks of the same site.
    await tx.insert(siteState).values({ siteId: site.id, workspaceId: site.workspaceId }).onConflictDoNothing();
    await tx.select({ id: siteState.siteId }).from(siteState).where(eq(siteState.siteId, site.id)).for("update");
    return save(tx, site, result, baseline, now);
  });
}

async function save(tx: Tx, site: Site, result: SpreadResult, baseline: string[], now: Date): Promise<Row> {
  const [last] = await tx.select().from(dnsSpread).where(eq(dnsSpread.siteId, site.id));
  const sameSite = last?.result.expected[0]?.host === result.expected[0]?.host;
  const was = last && sameSite ? mainOf(last.result) : baseline;
  const is = mainOf(result);
  const { all, wrong, other } = spreadCounts(result);
  // Only what the domain's own servers say is a change. On the first look, one that is everywhere already is old news.
  const moved = was.length > 0 && is.length > 0 && result.expected[0]!.from === "authoritative" && (!last || last.result.expected[0]?.from !== "ours") && !agrees(was, is) && (!!last || wrong > 0);
  let { changedAt, trackUntil } = (sameSite && last) || { changedAt: null, trackUntil: null };
  if (moved) {
    changedAt = now;
    trackUntil = new Date(now.getTime() + SPREAD_HOURS * 3_600_000);
  }
  const late = changedAt !== null && now.getTime() - changedAt.getTime() >= SPREAD_HOURS * 3_600_000;
  if (changedAt && all > 0 && !wrong) {
    await emitEvent(tx, {
      workspaceId: site.workspaceId, siteId: site.id, module: "monitoring", type: "monitoring.dns_reached", dedupeKey: `monitoring.dns_reached:${site.id}:${changedAt.toISOString()}`,
      payload: { host: result.expected[0]!.host, now: is, since: changedAt.toISOString(), until: now.toISOString(), places: all },
    });
    changedAt = trackUntil = null;
  } else if (late) trackUntil = null;
  const odd = wrong > 0 && (late || (!changedAt && wrong * 2 > all));
  await syncProblem(tx, site, "dns_spread", odd ? {
    cause: `${wrong} of ${all} public DNS servers show another address: ${other.slice(0, 5).join(", ") || "none"}`,
    lines: [late ? `The address changed more than ${SPREAD_HOURS} hours ago, so it should be the same everywhere by now.` : "Some visitors may see another server. If the site has a server in each country, mark these answers as fine."],
  } : null, now);
  const values = { result, at: now, changedAt, trackUntil };
  const [row] = await tx.insert(dnsSpread).values({ siteId: site.id, workspaceId: site.workspaceId, ...values }).onConflictDoUpdate({ target: dnsSpread.siteId, set: values }).returning();
  return row!;
}

/** Every hour: the sites whose day is over, the ones with a change on its way, and the ones where the hourly check saw another address. */
export async function runSpread({ workspaceId, siteId, signal }: JobContext, ask: Ask = liveAsk(), now = () => new Date()): Promise<JobResult> {
  const settings = await getSettings<MonitoringSettings>(db, workspaceId, "monitoring");
  const all = await db
    .select({ id: sites.id, workspaceId: sites.workspaceId, url: sites.url, domain: sites.domain, registrableDomain: sites.registrableDomain, spread: dnsSpread, seen: snapshots.data })
    .from(sites)
    .leftJoin(dnsSpread, eq(dnsSpread.siteId, sites.id))
    .leftJoin(snapshots, and(eq(snapshots.siteId, sites.id), eq(snapshots.kind, "dns")))
    .where(and(eq(sites.workspaceId, workspaceId), isNull(sites.archivedAt), siteId ? eq(sites.id, siteId) : undefined))
    .orderBy(sites.domain);
  const off = all.length ? await db.select({ id: siteCheckSettings.siteId }).from(siteCheckSettings).where(and(inArray(siteCheckSettings.siteId, all.map((s) => s.id)), eq(siteCheckSettings.check, "dns_records"), eq(siteCheckSettings.enabled, false))) : [];
  const at = now().getTime();
  const due = all.filter(({ id, spread: s, seen }) => {
    if (off.some((o) => o.id === id)) return false;
    if (siteId || !s || at - s.at.getTime() >= DAILY_MS || (s.trackUntil && s.trackUntil.getTime() > at)) return true;
    // The last hour ends the hunt, and says so when it isn't over.
    if (s.trackUntil) return true;
    const { host, a } = (seen ?? {}) as DnsData;
    const e = s.result.expected[0];
    return !!e && host === e.host && !!a?.length && e.a.length > 0 && !agrees(a, [...e.a, ...s.fine]);
  });
  const errors: JobError[] = [];
  let processed = 0;
  const limit = pLimit(CONCURRENCY);
  await Promise.all(due.map((site) => limit(async () => {
    signal.throwIfAborted();
    try {
      await checkSpread(site, { settings, now: now() }, ask);
      processed++;
    } catch (err) {
      signal.throwIfAborted();
      errors.push({ siteId: site.id, message: `${site.domain}: ${(err as Error).message}` });
    }
  })));
  return { processed, errors };
}
