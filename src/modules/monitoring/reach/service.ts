import { and, count, desc, eq, gt, isNull } from "drizzle-orm";
import { logUserAction } from "@/core/activity/service";
import { db } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { events } from "@/core/events/schema";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { globalpingToken } from "@/core/settings/sending";
import { getSettings } from "@/core/settings/service";
import { sites } from "@/core/sites/schema";
import { uuid } from "@/core/validation";
import { mergeConfig, type MonitoringSettings } from "../config";
import { reachChecks, siteCheckSettings } from "../schema";
import { lookNow, reachDeps, type ReachDeps } from "./check";
import { checkHost } from "./external";
import { globalping } from "./globalping";
import { resultLine, type ReachResult } from "./words";

/** A second click, or a colleague at the same moment, gets the same answer. */
const SAME_MS = 20_000;
const MAX_MS = 45_000;
/** The other countries are asked again after this long. */
const PLACES_MS = 5 * 60_000;
/** Without an account the service lets us ask about this often. */
const PER_HOUR = 30;

const providerOf = async (workspaceId: string, name: MonitoringSettings["reachProvider"]) => (name === "check-host" ? checkHost : globalping(await globalpingToken(workspaceId)));

/** Null: ask them now. */
async function knownPlaces(workspaceId: string, siteId: string): Promise<ReachResult["external"] | null> {
  // Copied answers don't count, and don't stay young.
  const fresh = and(eq(reachChecks.workspaceId, workspaceId), eq(reachChecks.asked, true));
  const [last] = await db.select({ result: reachChecks.result }).from(reachChecks).where(and(fresh, eq(reachChecks.siteId, siteId), gt(reachChecks.at, new Date(Date.now() - PLACES_MS)))).orderBy(desc(reachChecks.at)).limit(1);
  if (last?.result.external.state === "done") return last.result.external;
  const [n] = await db.select({ n: count() }).from(reachChecks).where(and(fresh, gt(reachChecks.at, new Date(Date.now() - 3_600_000))));
  return n!.n >= PER_HOUR ? { state: "limited", places: [] } : null;
}

export interface ReachAnswer {
  result: ReachResult;
  at: string;
  /** The alert that is open about it now. */
  problem: { id: string } | null;
}

export async function openDown(siteId: string) {
  const [e] = await db.select({ id: events.id }).from(events).where(and(eq(events.siteId, siteId), eq(events.type, "monitoring.site_down"), isNull(events.resolvedAt))).orderBy(desc(events.createdAt)).limit(1);
  return e ?? null;
}

export async function isItDown(user: CurrentUser, siteId: string, o: { ticketId?: string } = {}, given?: ReachDeps): Promise<ReachAnswer & { fresh: boolean }> {
  authorize(user, "monitoring.reach", { siteId });
  const [site] = await db.select({ id: sites.id, workspaceId: sites.workspaceId, domain: sites.domain, url: sites.url }).from(sites).where(and(eq(sites.id, uuid.parse(siteId)), siteScope(user), isNull(sites.archivedAt)));
  if (!site) throw new UserError("Site not found.");
  const [last] = await db.select().from(reachChecks).where(and(eq(reachChecks.siteId, siteId), gt(reachChecks.at, new Date(Date.now() - SAME_MS)))).orderBy(desc(reachChecks.at)).limit(1);
  if (last) return { result: last.result, at: last.at.toISOString(), problem: await openDown(siteId), fresh: last.ticketId !== (o.ticketId ?? null) && !!o.ticketId };
  const [settings, own] = await Promise.all([getSettings<MonitoringSettings>(db, site.workspaceId, "monitoring"), db.select().from(siteCheckSettings).where(eq(siteCheckSettings.siteId, siteId))]);
  const known = (settings.externalCheck && (await knownPlaces(site.workspaceId, siteId))) || undefined;
  const deps = given ?? { ...reachDeps, provider: await providerOf(site.workspaceId, settings.reachProvider) };
  const result = await lookNow(site, { config: mergeConfig(settings, own), controlUrls: settings.controlUrls, external: settings.externalCheck, known, signal: AbortSignal.timeout(MAX_MS) }, deps);
  const row = await db.transaction(async (tx) => {
    const [saved] = await tx.insert(reachChecks).values({ workspaceId: site.workspaceId, siteId, ticketId: o.ticketId, userId: user.id, verdict: result.verdict, result, asked: settings.externalCheck && !known }).returning();
    await logUserAction(tx, user, { action: "monitoring.reach", target: { type: "site", id: siteId, name: site.domain }, data: { result: resultLine(result) } });
    return saved!;
  });
  return { result, at: row.at.toISOString(), problem: await openDown(siteId), fresh: true };
}
