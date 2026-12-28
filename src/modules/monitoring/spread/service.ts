import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { getSettings } from "@/core/settings/service";
import { sites } from "@/core/sites/schema";
import { uuid } from "@/core/validation";
import type { MonitoringSettings } from "../config";
import type { ReachResult } from "../reach/words";
import { dnsSpread, reachChecks } from "../schema";
import { type Ask, liveAsk } from "./look";
import { checkSpread } from "./run";
import { spreadCounts, type SpreadResult } from "./words";

/** A second click gets the same answer. */
const SAME_MS = 20_000;

export interface Where {
  dns: { result: SpreadResult; at: string; changedAt: string | null } | null;
  /** The last time it was opened from other countries. */
  reach: { places: ReachResult["external"]["places"]; ours: ReachResult["ours"]; at: string } | null;
  external: boolean;
}

export async function getWhere(user: CurrentUser, siteId: string): Promise<Where> {
  authorize(user, "monitoring.read", { siteId });
  const [[dns], [reach], settings] = await Promise.all([
    db.select().from(dnsSpread).where(and(eq(dnsSpread.siteId, siteId), eq(dnsSpread.workspaceId, user.workspace.id))),
    db.select().from(reachChecks).where(and(eq(reachChecks.siteId, siteId), eq(reachChecks.workspaceId, user.workspace.id), sql`${reachChecks.result}->'external'->>'state' = 'done'`)).orderBy(desc(reachChecks.at)).limit(1),
    getSettings<MonitoringSettings>(db, user.workspace.id, "monitoring"),
  ]);
  return {
    dns: dns ? { result: dns.result, at: dns.at.toISOString(), changedAt: dns.changedAt?.toISOString() ?? null } : null,
    reach: reach ? { places: reach.result.external.places, ours: reach.result.ours, at: reach.at.toISOString() } : null,
    external: settings.externalCheck,
  };
}

async function findSite(user: CurrentUser, siteId: string) {
  const [site] = await db.select({ id: sites.id, workspaceId: sites.workspaceId, domain: sites.domain, registrableDomain: sites.registrableDomain, url: sites.url }).from(sites).where(and(eq(sites.id, uuid.parse(siteId)), siteScope(user), isNull(sites.archivedAt)));
  if (!site) throw new UserError("Site not found.");
  return site;
}

/** Asks all the DNS servers again. `more`: also about email and name servers. */
export async function checkDnsNow(user: CurrentUser, siteId: string, more = false, ask: Ask = liveAsk()) {
  authorize(user, "monitoring.reach", { siteId });
  const site = await findSite(user, siteId);
  const [last] = await db.select({ at: dnsSpread.at }).from(dnsSpread).where(eq(dnsSpread.siteId, siteId));
  if (last && !more && Date.now() - last.at.getTime() < SAME_MS) return;
  await checkSpread(site, { settings: await getSettings<MonitoringSettings>(db, site.workspaceId, "monitoring"), more }, ask);
}

/** The other answers are on purpose: a server in each country, or a big network. */
export async function acceptSpread(user: CurrentUser, siteId: string, ask: Ask = liveAsk()) {
  authorize(user, "monitoring.ack", { siteId });
  const site = await findSite(user, siteId);
  await db.transaction(async (tx) => {
    const [row] = await tx.select().from(dnsSpread).where(eq(dnsSpread.siteId, siteId)).for("update");
    const { other } = row ? spreadCounts(row.result) : { other: [] };
    if (!row || !other.length) throw new UserError("All of them say the same.");
    await tx.update(dnsSpread).set({ fine: [...new Set([...row.fine, ...other])].slice(-100), changedAt: null, trackUntil: null }).where(eq(dnsSpread.siteId, siteId));
    await logUserAction(tx, user, { action: "monitoring.dns_fine", target: { type: "site", id: siteId, name: site.domain }, data: { answers: other.join(", ") } });
  });
  await checkSpread(site, { settings: await getSettings<MonitoringSettings>(db, site.workspaceId, "monitoring") }, ask);
}
