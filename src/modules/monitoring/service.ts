import { and, asc, desc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { z } from "zod";
import { tellOver } from "@/core/inbox/signal";
import { diff, logUserAction } from "@/core/activity/service";
import { clients } from "@/core/clients/schema";
import { db, type Executor } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { events } from "@/core/events/schema";
import { getSettings } from "@/core/settings/service";
import { lifecycleOf } from "@/core/sites/constants";
import { parseDomain } from "@/core/sites/domain";
import { iconSrc } from "@/core/sites/icons";
import { siteAccess, siteIcons, sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { CHECK_KEYS, checkLabel, SETTING_KEYS, type SettingKey } from "./checks/meta";
import type { CheckResult } from "./checks/types";
import { siteConfig, siteConfigSchemas, type MonitoringSettings, type SiteConfigs } from "./config";
import { daysLeft, effectiveExpiry } from "./expiry";
import { acceptSitemap } from "./hourly/sitemap";
import { listProblems, openProblems as sortProblems } from "./open-problems";
import { syncProblem, type BaselineKind } from "./problems";
import { effectiveProviders, payOf } from "./providers/service";
import { siteLook } from "./site-status";
import { SITE_STATUSES, type SiteStatus } from "./statuses";
import { baselines, checkState, domainInfo, incidents, siteCheckSettings, siteProviders, siteState, snapshots, sslInfo } from "./schema";

/* ---------- Dashboard ---------- */

export { SITE_STATUSES, type SiteStatus };

export interface MonitoringFilters {
  clientId?: string;
  userId?: string;
  status?: SiteStatus;
  /** Names as `listProviderNames` gives them. */
  registrar?: string;
  hosting?: string;
  /** Only this one, archived or not. */
  siteId?: string;
}

const sitemapSeen = alias(snapshots, "sitemap_seen");
const wooSeen = alias(snapshots, "woo_seen");
const number = (t: typeof sitemapSeen | typeof wooSeen, field: string) => sql<number | null>`(${t.summary}->>${field}::text)::int`;

/** Every site the user may see, the ones with problems first. */
export async function listMonitoring(user: CurrentUser, f: MonitoringFilters = {}, now = new Date()) {
  authorize(user, "monitoring.read");
  const where: (SQL | undefined)[] = [siteScope(user), f.siteId ? eq(sites.id, f.siteId) : isNull(sites.archivedAt)];
  if (f.clientId) where.push(eq(sites.clientId, f.clientId));
  if (f.userId) {
    where.push(inArray(sites.id, db.select({ id: siteAccess.siteId }).from(siteAccess).where(eq(siteAccess.userId, f.userId))));
  }
  const rows = await db
    .select({
      id: sites.id, name: sites.name, domain: sites.domain, registrableDomain: sites.registrableDomain, url: sites.url, iconVersion: siteIcons.version, providers: siteProviders, siteStatus: sites.status, stage: sites.stage, clientId: sites.clientId, client: clients.name, createdAt: sites.createdAt, platform: sites.platform, hasWoocommerce: sites.hasWoocommerce,
      status: siteState.status, downSince: siteState.downSince, lastCheckedAt: siteState.lastCheckedAt, lastMs: siteState.lastMs, lastError: siteState.lastError,
      domainInfo: {
        expiresAt: domainInfo.expiresAt, manualExpiresAt: domainInfo.manualExpiresAt, source: domainInfo.source, error: domainInfo.error,
      },
      sslExpiresAt: sslInfo.validTo, sslValid: sslInfo.isValid,
      pages: number(sitemapSeen, "count"),
      products: number(wooSeen, "total"),
    })
    .from(sites)
    .leftJoin(siteState, eq(siteState.siteId, sites.id))
    .leftJoin(siteIcons, eq(siteIcons.siteId, sites.id))
    .leftJoin(domainInfo, and(eq(domainInfo.siteId, sites.id), eq(domainInfo.domain, sites.registrableDomain)))
    .leftJoin(sslInfo, eq(sslInfo.siteId, sites.id))
    .leftJoin(siteProviders, eq(siteProviders.siteId, sites.id))
    .leftJoin(sitemapSeen, and(eq(sitemapSeen.siteId, sites.id), eq(sitemapSeen.kind, "sitemap")))
    .leftJoin(wooSeen, and(eq(wooSeen.siteId, sites.id), eq(wooSeen.kind, "woo"), eq(sites.hasWoocommerce, true)))
    .leftJoin(clients, eq(clients.id, sites.clientId))
    .where(and(...where))
    .orderBy(asc(sites.name));
  if (!rows.length) return { sites: [], counts: countStatuses([]) };
  const alerts = await listProblems(user, now, { siteId: f.siteId, openOnly: true });
  const open = await db
    .select({ siteId: incidents.siteId, kind: incidents.kind, cause: incidents.cause, startedAt: incidents.startedAt })
    .from(incidents)
    .where(and(eq(incidents.workspaceId, user.workspace.id), isNull(incidents.resolvedAt)))
    .orderBy(asc(incidents.startedAt));
  const left = (d: Date | null | undefined) => (d ? daysLeft(d, now) : null);
  const list = rows
    .map(({ siteStatus, stage, status, domainInfo: domain, sslExpiresAt, providers, registrableDomain, url, iconVersion, ...site }) => {
      const { registrar, hosting, reseller } = effectiveProviders(providers, { registrableDomain, url });
      const pay = can(user, "monitoring.renewals.manage", { siteId: site.id }) ? payOf(providers) : null;
      const problems = open.filter((i) => i.siteId === site.id).map((i) => ({ kind: i.kind, check: checkLabel(i.kind), cause: i.cause, startedAt: i.startedAt }));
      const openProblems = sortProblems(user, alerts.filter((p) => p.event.siteId === site.id), now, () => registrar.name);
      return { ...site, url, icon: iconSrc(site.id, iconVersion), registrar: registrar.name, registrarUrl: registrar.url, reseller, pay: pay && { at: pay.at, url: pay.url }, hosting: hosting.name, domainExpiresAt: effectiveExpiry(domain)?.expiresAt ?? null, sslExpiresAt, domainDays: left(effectiveExpiry(domain)?.expiresAt), sslDays: left(sslExpiresAt), problems, openProblems, ...siteLook(lifecycleOf({ status: siteStatus, stage }), status, openProblems) };
    })
    .sort((a, b) => SITE_STATUSES.indexOf(a.status) - SITE_STATUSES.indexOf(b.status));
  const shown = list.filter((s) => (!f.registrar || s.registrar === f.registrar) && (!f.hosting || s.hosting === f.hosting));
  return { sites: f.status ? shown.filter((s) => s.status === f.status) : shown, counts: countStatuses(shown) };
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
  await findSite(db, user, siteId);
  const [[state], states, settings, history, defaults] = await Promise.all([
    db.select().from(siteState).where(eq(siteState.siteId, siteId)),
    db.select().from(checkState).where(eq(checkState.siteId, siteId)),
    db.select().from(siteCheckSettings).where(eq(siteCheckSettings.siteId, siteId)),
    db.select({ incident: incidents, byName: users.name, byEmail: users.email }).from(incidents).leftJoin(users, eq(users.id, incidents.falseAlarmBy)).where(eq(incidents.siteId, siteId)).orderBy(desc(incidents.startedAt)).limit(50),
    getSettings<MonitoringSettings>(db, user.workspace.id, "monitoring"),
  ]);
  const seesTeam = can(user, "core.sites.internal", { siteId });
  return {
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
    incidents: history.map(({ incident: i, byName, byEmail }) => ({
      id: i.id, kind: i.kind, check: checkLabel(i.kind), cause: i.cause, startedAt: i.startedAt, resolvedAt: i.resolvedAt,
      /** `by` is null for people who don't see the team. */
      falseAlarm: i.falseAlarmAt && { by: seesTeam ? byName || byEmail : null },
    })),
    /** For the settings form: every check, the hourly ones too. */
    switches: SETTING_KEYS.map((key) => ({ key, enabled: settings.find((s) => s.check === key)?.enabled ?? true })),
    config: Object.fromEntries(SETTING_KEYS.map((key) => [key, siteConfig(settings, key)])) as SiteConfigs,
    defaults,
  };
}

const oneCheck = z.object({ enabled: z.boolean(), config: z.record(z.string(), z.unknown()).default({}) });
export type SiteChecksInput = Record<SettingKey, z.input<typeof oneCheck>>;

/** Saves all the checks of a site at once, as the form shows them. */
export async function saveSiteChecks(user: CurrentUser, siteId: string, input: SiteChecksInput) {
  authorize(user, "monitoring.settings", { siteId });
  const rows = SETTING_KEYS.map((check) => {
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
    const before = flat(SETTING_KEYS.map((check) => ({ check, enabled: old.find((o) => o.check === check)?.enabled ?? true, config: siteConfig(old, check) })));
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

/** It is over, and it never really happened: it leaves the online percent and the 90 days, but not the history. */
export async function markFalseAlarm(user: CurrentUser, incidentId: string) {
  const [incident] = await db.select().from(incidents).where(and(eq(incidents.id, incidentId), eq(incidents.workspaceId, user.workspace.id)));
  if (!incident) throw new UserError("Incident not found.");
  const { siteId, kind, cause, startedAt } = incident;
  authorize(user, "monitoring.ack", { siteId });
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    const [open] = await tx.select({ id: incidents.id }).from(incidents).where(and(eq(incidents.id, incidentId), isNull(incidents.resolvedAt)));
    if (open) throw new UserError("This problem is still open. Only one that is over can be a false alarm.");
    const marked = await tx.update(incidents).set({ falseAlarmAt: new Date(), falseAlarmBy: user.id }).where(and(eq(incidents.id, incidentId), isNull(incidents.falseAlarmAt))).returning({ id: incidents.id });
    if (!marked.length) return;
    await logUserAction(tx, user, {
      action: "monitoring.false_alarm",
      target: { type: "site", id: siteId, name: site.domain },
      data: { check: checkLabel(kind), cause, startedAt: startedAt.toISOString() },
    });
  });
}

/** The mark was a mistake: the incident counts as downtime again. */
export async function undoFalseAlarm(user: CurrentUser, incidentId: string) {
  const [incident] = await db.select().from(incidents).where(and(eq(incidents.id, incidentId), eq(incidents.workspaceId, user.workspace.id)));
  if (!incident) throw new UserError("Incident not found.");
  const { siteId, kind, cause, startedAt } = incident;
  authorize(user, "monitoring.ack", { siteId });
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    const undone = await tx.update(incidents).set({ falseAlarmAt: null, falseAlarmBy: null }).where(and(eq(incidents.id, incidentId), isNotNull(incidents.falseAlarmAt))).returning({ id: incidents.id });
    if (!undone.length) return;
    await logUserAction(tx, user, {
      action: "monitoring.false_alarm_undo",
      target: { type: "site", id: siteId, name: site.domain },
      data: { check: checkLabel(kind), cause, startedAt: startedAt.toISOString() },
    });
  });
}

/** One check runs like on the other sites again. The rest stays as it is saved. */
export async function resetSiteCheck(user: CurrentUser, siteId: string, key: SettingKey) {
  authorize(user, "monitoring.settings", { siteId });
  await findSite(db, user, siteId);
  const saved = await db.select().from(siteCheckSettings).where(eq(siteCheckSettings.siteId, siteId));
  const input = SETTING_KEYS.map((k) => [k, k === key ? { enabled: true } : { enabled: saved.find((s) => s.check === k)?.enabled ?? true, config: siteConfig(saved, k) }]);
  await saveSiteChecks(user, siteId, Object.fromEntries(input) as SiteChecksInput);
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

/** Incidents that "Intentional change" settles, for each baseline. */
const ACCEPTS: Record<BaselineKind, string[]> = {
  sitemap: ["sitemap_pages"],
  woo: ["woo"],
  dns: ["dns_a", "dns_mx", "domain_ns", "domain_lock"],
};

/** "Intentional change": what we see now becomes the normal state, and its alerts are acknowledged. */
export async function acceptChange(user: CurrentUser, siteId: string, kind: BaselineKind) {
  authorize(user, "monitoring.ack", { siteId });
  const kinds = ACCEPTS[kind];
  // Comes from the browser.
  if (!kinds) throw new UserError("Unknown change.");
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    const now = new Date();
    // The hourly job works on the same rows.
    await tx.select({ id: siteState.siteId }).from(siteState).where(eq(siteState.siteId, siteId)).for("update");
    const [open] = await tx
      .select({ id: incidents.id })
      .from(incidents)
      .where(and(eq(incidents.siteId, siteId), inArray(incidents.kind, kinds), isNull(incidents.resolvedAt)));
    const [seen] = await tx.select().from(snapshots).where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, kind)));
    if (!open || !seen) throw new UserError("There is no change to accept.");
    const [old] = await tx.select().from(baselines).where(and(eq(baselines.siteId, siteId), eq(baselines.kind, kind)));
    // DNS keeps what this run couldn't see. The sitemap's snapshot also lists the missing pages, which are settled now.
    const { missing, ...current } = seen.data;
    const data = kind === "dns" ? { ...old?.data, ...current } : kind === "sitemap" ? { ...acceptSitemap(old?.data, seen.data) } : current;
    const set = { data, setAt: now, setBy: user.id };
    if (missing) {
      await tx
        .update(snapshots)
        .set({ data: { ...current, missing: [] }, summary: { ...seen.summary, missingCount: 0, missing: [], many: false } })
        .where(and(eq(snapshots.siteId, siteId), eq(snapshots.kind, kind)));
    }
    await tx
      .insert(baselines)
      .values({ workspaceId: user.workspace.id, siteId, kind, ...set })
      .onConflictDoUpdate({ target: [baselines.siteId, baselines.kind], set });
    const taken = await tx
      .update(events)
      .set({ ackedAt: now, ackedBy: user.id })
      .where(
        and(
          eq(events.siteId, siteId), eq(events.module, "monitoring"), isNull(events.resolvedAt), isNull(events.ackedAt),
          inArray(sql`${events.payload}->>'check'`, kinds),
        ),
      )
      .returning({ id: events.id });
    await tellOver(tx, user.workspace.id, taken.map((e) => e.id));
    for (const k of kinds) await syncProblem(tx, { id: siteId, workspaceId: user.workspace.id }, k, null, now, { silent: true });
    await logUserAction(tx, user, {
      action: "monitoring.accept_change",
      target: { type: "site", id: siteId, name: site.domain },
      data: { kind },
    });
  });
}
