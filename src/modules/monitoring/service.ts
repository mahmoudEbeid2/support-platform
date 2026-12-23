import { and, asc, desc, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { clients } from "@/core/clients/schema";
import { db, type Executor } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { getSettings } from "@/core/settings/service";
import { parseDomain } from "@/core/sites/domain";
import { siteAccess, sites } from "@/core/sites/schema";
import { CHECK_KEYS, checkLabel, type CheckKey } from "./checks/meta";
import type { CheckResult } from "./checks/types";
import { siteConfig, siteConfigSchemas, type MonitoringSettings, type SiteConfigs } from "./config";
import { checkState, incidents, siteCheckSettings, siteState } from "./schema";

/* ---------- Dashboard ---------- */

export const SITE_STATUSES = ["down", "warning", "blocked", "unknown", "up", "paused"] as const;
export type SiteStatus = (typeof SITE_STATUSES)[number];

/** One word for a site: an open warning on a working site is `warning`. */
function overall(paused: boolean, status: string | null, openProblems: number): SiteStatus {
  if (paused) return "paused";
  if (status === "down" || status === "blocked") return status;
  if (openProblems > 0) return "warning";
  return status === "up" ? "up" : "unknown";
}

export interface MonitoringFilters {
  clientId?: string;
  userId?: string;
  status?: SiteStatus;
}

/** Every site the user may see, the ones with problems first. */
export async function listMonitoring(user: CurrentUser, f: MonitoringFilters = {}) {
  authorize(user, "monitoring.read");
  const where: (SQL | undefined)[] = [siteScope(user), isNull(sites.archivedAt)];
  if (f.clientId) where.push(eq(sites.clientId, f.clientId));
  if (f.userId) {
    where.push(inArray(sites.id, db.select({ id: siteAccess.siteId }).from(siteAccess).where(eq(siteAccess.userId, f.userId))));
  }
  const rows = await db
    .select({
      id: sites.id, name: sites.name, domain: sites.domain, siteStatus: sites.status, client: clients.name,
      status: siteState.status, lastCheckedAt: siteState.lastCheckedAt, lastMs: siteState.lastMs, lastError: siteState.lastError,
    })
    .from(sites)
    .leftJoin(siteState, eq(siteState.siteId, sites.id))
    .leftJoin(clients, eq(clients.id, sites.clientId))
    .where(and(...where))
    .orderBy(asc(sites.name));
  if (!rows.length) return { sites: [], counts: countStatuses([]) };
  const open = await db
    .select({ siteId: incidents.siteId, kind: incidents.kind, cause: incidents.cause, startedAt: incidents.startedAt })
    .from(incidents)
    .where(and(eq(incidents.workspaceId, user.workspace.id), isNull(incidents.resolvedAt)))
    .orderBy(asc(incidents.startedAt));
  const list = rows
    .map(({ siteStatus, status, ...site }) => {
      const problems = open.filter((i) => i.siteId === site.id).map((i) => ({ check: checkLabel(i.kind), cause: i.cause, startedAt: i.startedAt }));
      return { ...site, status: overall(siteStatus === "paused", status, problems.length), problems };
    })
    .sort((a, b) => SITE_STATUSES.indexOf(a.status) - SITE_STATUSES.indexOf(b.status));
  return { sites: f.status ? list.filter((s) => s.status === f.status) : list, counts: countStatuses(list) };
}

const countStatuses = (list: { status: SiteStatus }[]) =>
  Object.fromEntries(SITE_STATUSES.map((s) => [s, list.filter((x) => x.status === s).length])) as Record<SiteStatus, number>;

/* ---------- One site ---------- */

async function findSite(ex: Executor, user: CurrentUser, siteId: string) {
  const [site] = await ex
    .select({ id: sites.id, domain: sites.domain, status: sites.status, archivedAt: sites.archivedAt })
    .from(sites)
    .where(and(eq(sites.id, siteId), siteScope(user)));
  if (!site) throw new UserError("Site not found.");
  return site;
}

export async function getSiteMonitoring(user: CurrentUser, siteId: string) {
  authorize(user, "monitoring.read", { siteId });
  const site = await findSite(db, user, siteId);
  const [[state], states, settings, history, defaults] = await Promise.all([
    db.select().from(siteState).where(eq(siteState.siteId, siteId)),
    db.select().from(checkState).where(eq(checkState.siteId, siteId)),
    db.select().from(siteCheckSettings).where(eq(siteCheckSettings.siteId, siteId)),
    db.select().from(incidents).where(eq(incidents.siteId, siteId)).orderBy(desc(incidents.startedAt)).limit(50),
    getSettings<MonitoringSettings>(db, user.workspace.id, "monitoring"),
  ]);
  const open = history.filter((i) => !i.resolvedAt).length;
  return {
    status: overall(site.status === "paused", state?.status ?? null, open),
    state: state ?? null,
    checks: CHECK_KEYS.map((key) => {
      const own = states.find((s) => s.check === key);
      return {
        key,
        enabled: settings.find((s) => s.check === key)?.enabled ?? true,
        status: own?.status ?? "unknown",
        since: own?.since ?? null,
        lastCheckedAt: own?.lastCheckedAt ?? null,
        result: (own?.lastResult ?? null) as CheckResult | null,
      };
    }),
    incidents: history.map((i) => ({ id: i.id, check: checkLabel(i.kind), cause: i.cause, startedAt: i.startedAt, resolvedAt: i.resolvedAt })),
    config: Object.fromEntries(CHECK_KEYS.map((key) => [key, siteConfig(settings, key)])) as SiteConfigs,
    defaults,
  };
}

const oneCheck = z.object({ enabled: z.boolean(), config: z.record(z.string(), z.unknown()).default({}) });
export type SiteChecksInput = Record<CheckKey, z.input<typeof oneCheck>>;

/** Saves all the checks of a site at once, as the form shows them. */
export async function saveSiteChecks(user: CurrentUser, siteId: string, input: SiteChecksInput) {
  authorize(user, "monitoring.settings", { siteId });
  const rows = CHECK_KEYS.map((check) => {
    const { enabled, config } = oneCheck.parse(input[check]);
    const clean: Record<string, unknown> = siteConfigSchemas[check].parse(config);
    if (Array.isArray(clean.allowedHosts)) {
      clean.allowedHosts = [...new Set(clean.allowedHosts.map((h) => parseDomain(String(h)).domain))];
    }
    return { check, enabled, config: clean };
  });
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    const old = await tx.select().from(siteCheckSettings).where(eq(siteCheckSettings.siteId, siteId));
    const flat = (list: { check: string; enabled: boolean; config: Record<string, unknown> }[]) =>
      Object.fromEntries(list.map(({ check, enabled, config }) => [check, { enabled, ...config }]));
    const before = flat(CHECK_KEYS.map((check) => ({ check, enabled: old.find((o) => o.check === check)?.enabled ?? true, config: siteConfig(old, check) })));
    await tx
      .insert(siteCheckSettings)
      .values(rows.map((r) => ({ ...r, siteId, workspaceId: user.workspace.id })))
      .onConflictDoUpdate({
        target: [siteCheckSettings.siteId, siteCheckSettings.check],
        set: { enabled: sql`excluded.enabled`, config: sql`excluded.config`, updatedAt: new Date() },
      });
    await logUserAction(tx, user, {
      action: "monitoring.settings_change",
      target: { type: "site", id: siteId, name: site.domain },
      data: diff(before, flat(rows)),
    });
  });
}

/** After a redesign: the current homepage size becomes the normal one. The next run closes the warning. */
export async function acceptPageSize(user: CurrentUser, siteId: string) {
  authorize(user, "monitoring.ack", { siteId });
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    const key = and(eq(checkState.siteId, siteId), eq(checkState.check, "page_size"));
    const [state] = await tx.select().from(checkState).where(key).for("update");
    const last = state?.lastResult as unknown as CheckResult | undefined;
    if (state?.status !== "failing" || !last?.metrics?.size) throw new UserError("There is no page size warning to accept.");
    await tx
      .update(checkState)
      .set({ lastResult: { ...last, metrics: { ...last.metrics, average: last.metrics.size } } })
      .where(key);
    await logUserAction(tx, user, {
      action: "monitoring.accept_page_size",
      target: { type: "site", id: siteId, name: site.domain },
      data: { from: last.metrics.average, to: last.metrics.size },
    });
  });
}
