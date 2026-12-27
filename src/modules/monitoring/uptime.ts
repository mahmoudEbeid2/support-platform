import { setTimeout as sleep } from "node:timers/promises";
import { and, desc, eq, inArray, isNull, lt } from "drizzle-orm";
import pLimit from "p-limit";
import { db } from "@/core/db/client";
import { events } from "@/core/events/schema";
import { isSilent } from "@/core/events/silent";
import { closeEvents, emitEvent } from "@/core/events/service";
import { safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import type { JobError } from "@/core/jobs/schema";
import type { JobContext, JobResult } from "@/core/modules/types";
import { getSettings } from "@/core/settings/service";
import { sites } from "@/core/sites/schema";
import { LOAD_DAYS } from "./load-ranges";
import { probeSite, type Results } from "./checks";
import { resolveHost } from "./checks/dns";
import { CHECK_KEYS, CHECKS, type CheckKey } from "./checks/meta";
import type { Resolver, Site } from "./checks/types";
import { isActive, mergeConfig, type CheckConfig, type MonitoringSettings, type StoredCheckSettings } from "./config";
import { checkResults, checkState, siteCheckSettings, siteState } from "./schema";
import { applyOutcome } from "./state";

export interface UptimeDeps {
  get: Fetcher;
  resolve: Resolver;
  retryDelayMs: number;
  now(): Date;
}

const realDeps: UptimeDeps = { get: safeFetch, resolve: resolveHost, retryDelayMs: 15_000, now: () => new Date() };

/** No new retry pass after this, so a mass outage can't push the run past its timeout. */
const RETRY_BUDGET_MS = 4 * 60_000;
/** Sites going down together are suspicious before they are half of the list. */
const MASS_FAILURE = 3;

interface Target {
  site: Site;
  config: CheckConfig;
  active: ReadonlySet<CheckKey>;
  /** Known before this run, so there is nothing to confirm with a retry. */
  failing: ReadonlySet<string>;
  previous: Partial<Record<CheckKey, Record<string, number>>>;
  wasDown: boolean;
  results: Results;
  attempts: number;
  failedAt?: Date;
  crash?: string;
  unreadable?: string;
}

async function loadTargets(workspaceId: string, siteId: string | undefined, settings: MonitoringSettings): Promise<Target[]> {
  const list = await db
    .select({ id: sites.id, workspaceId: sites.workspaceId, domain: sites.domain, url: sites.url })
    .from(sites)
    .where(
      and(
        eq(sites.workspaceId, workspaceId),
        isNull(sites.archivedAt),
        siteId ? eq(sites.id, siteId) : undefined,
      ),
    )
    .orderBy(sites.domain);
  if (!list.length) return [];
  const ids = list.map((s) => s.id);
  const [settingRows, states, overall] = await Promise.all([
    db.select().from(siteCheckSettings).where(inArray(siteCheckSettings.siteId, ids)),
    db.select().from(checkState).where(inArray(checkState.siteId, ids)),
    db.select({ siteId: siteState.siteId, downSince: siteState.downSince }).from(siteState).where(inArray(siteState.siteId, ids)),
  ]);
  const down = new Set(overall.filter((s) => s.downSince).map((s) => s.siteId));
  return list.map((site) => {
    const rows: StoredCheckSettings[] = settingRows.filter((r) => r.siteId === site.id);
    const own = states.filter((r) => r.siteId === site.id);
    const config = mergeConfig(settings, rows);
    return {
      site,
      config,
      active: new Set(CHECK_KEYS.filter((c) => isActive(c, rows, config))),
      failing: new Set(own.filter((s) => s.status === "failing").map((s) => s.check)),
      previous: Object.fromEntries(own.map((s) => [s.check, s.lastResult?.metrics])),
      wasDown: down.has(site.id),
      results: {},
      attempts: 0,
    };
  });
}

const failed = (t: Target) => CHECK_KEYS.filter((c) => t.results[c]?.status === "fail");
const isDown = (t: Target) => failed(t).some((c) => CHECKS[c].down);
/** Down without any answer from the site: our own network can cause it too. */
const noAnswer = ({ results: { dns, http } }: Target) => dns?.status === "fail" || (http?.status === "fail" && !http.httpStatus);
/** Confirm new failures only. `slow` already waits for three runs. */
const needsRetry = (t: Target) => failed(t).some((c) => CHECKS[c].failAfter === 1 && !t.failing.has(c));

/** Any answer counts: we only want to know whether we can reach the internet. */
export async function networkWorks(urls: string[], get: Fetcher, signal: AbortSignal) {
  try {
    await Promise.any(urls.map((url) => get(url, { timeoutMs: 10_000, maxBytes: 1024, signal })));
    return true;
  } catch {
    signal.throwIfAborted();
    return false;
  }
}

const NETWORK_ISSUE = "monitoring.monitor_network_issue";
const NETWORK_OK = "monitoring.monitor_network_recovered";

/** One event when our network breaks and one when it works again. */
async function saveNetworkState(workspaceId: string, broken: boolean, now: Date, payload: Record<string, unknown> = {}) {
  if (isSilent()) return;
  await db.transaction(async (tx) => {
    const [last] = await tx
      .select({ id: events.id, type: events.type, payload: events.payload })
      .from(events)
      .where(and(eq(events.workspaceId, workspaceId), eq(events.module, "monitoring"), inArray(events.type, [NETWORK_ISSUE, NETWORK_OK])))
      .orderBy(desc(events.createdAt))
      .limit(1);
    if ((last?.type === NETWORK_ISSUE) === broken) return;
    const event = { workspaceId, module: "monitoring" };
    if (broken) {
      await emitEvent(tx, {
        ...event,
        type: NETWORK_ISSUE,
        dedupeKey: `${NETWORK_ISSUE}:${now.toISOString()}`,
        payload: { ...payload, since: now.toISOString() },
      });
    } else {
      await closeEvents(tx, { ...event, types: [NETWORK_ISSUE] });
      await emitEvent(tx, {
        ...event,
        type: NETWORK_OK,
        dedupeKey: `${NETWORK_OK}:${last!.id}`,
        payload: { since: last!.payload.since, until: now.toISOString() },
      });
    }
  });
}

/**
 * Checks every active site of a workspace, or one of them. Works in passes: all
 * sites first, then only those with a new failure, so waiting for the retries
 * costs the same for one site and for fifty.
 */
export async function runUptime({ workspaceId, siteId, signal }: JobContext, deps: UptimeDeps = realDeps): Promise<JobResult> {
  const started = performance.now();
  const settings = await getSettings<MonitoringSettings>(db, workspaceId, "monitoring");
  const targets = await loadTargets(workspaceId, siteId, settings);
  if (!targets.length) return { processed: 0, errors: [] };

  const limit = pLimit(settings.concurrency);
  let pending = targets;
  // Checked just before the last attempt and again after it. Otherwise a problem of ours that ends
  // while the site times out would look like a problem of the site.
  let networkBefore = true;
  for (let attempt = 1; pending.length; attempt++) {
    if (attempt > settings.retries) networkBefore = !pending.some(noAnswer) || (await networkWorks(settings.controlUrls, deps.get, signal));
    await Promise.all(
      pending.map((t) =>
        limit(async () => {
          signal.throwIfAborted();
          const at = deps.now();
          t.attempts = attempt;
          t.unreadable = undefined;
          try {
            t.results = await probeSite(t.site, { ...deps, config: t.config, active: t.active, previous: t.previous, signal, onUnreadable: (err) => { t.unreadable = err.message; } });
            t.crash = undefined;
          } catch (err) {
            // A bug or a strange page in one site must not stop the others.
            signal.throwIfAborted();
            t.results = {};
            t.crash = (err as Error).message;
          }
          if (needsRetry(t)) t.failedAt ??= at;
        }),
      ),
    );
    pending = pending.filter((t) => needsRetry(t) || t.crash);
    if (!pending.length || attempt > settings.retries || performance.now() - started > RETRY_BUDGET_MS) break;
    await sleep(deps.retryDelayMs, undefined, { signal });
  }

  const now = deps.now();
  const down = targets.filter(isDown);
  const suspicious = down.length * 2 > targets.length || down.filter((t) => !t.wasDown).length >= MASS_FAILURE;
  // One site is enough to ask: nobody goes down for a timeout before we know that our own network works.
  const unsure = down.some((t) => !t.wasDown && noAnswer(t));
  const broken = (suspicious || unsure) && !(networkBefore && (await networkWorks(settings.controlUrls, deps.get, signal)));
  // After a mass failure nothing in this run can be trusted, otherwise only the sites without an answer.
  const skipped = new Set(!broken ? [] : suspicious ? targets : down.filter(noAnswer));
  const failedCount = suspicious ? down.length : skipped.size;
  await saveNetworkState(workspaceId, broken, now, { failed: failedCount, checked: targets.length });

  const errors: JobError[] = [];
  if (broken) {
    errors.push({ message: `Network problem on the monitoring server: ${failedCount} of ${targets.length} sites and the control URLs failed. ${suspicious ? "No site was changed." : "These sites were not changed."}` });
    if (suspicious) return { processed: targets.length, errors };
  }
  let processed = 0;
  for (const t of targets) {
    if (skipped.has(t)) continue;
    signal.throwIfAborted();
    if (t.crash) {
      errors.push({ siteId: t.site.id, message: `${t.site.domain}: ${t.crash}` });
      continue;
    }
    try {
      await applyOutcome(t.site, { results: t.results, active: t.active, attempts: t.attempts, failedAt: t.failedAt, now, blockedAlertMinutes: settings.blockedAlertMinutes });
      processed++;
      // Not a problem of the site: its state stays as it was.
      if (t.unreadable) errors.push({ siteId: t.site.id, message: `${t.site.domain}: ${t.unreadable}` });
    } catch (err) {
      errors.push({ siteId: t.site.id, message: `${t.site.domain}: ${(err as Error).message}` });
    }
  }
  return { processed, errors };
}

const ADDRESS_CHECKS: ReadonlySet<CheckKey> = new Set(["dns", "http", "wp_error"]);

/** Any address the way a site is checked, with the same settings and the same second look before it counts as down. Nothing is saved. */
export async function probeAddresses(workspaceId: string, urls: string[], signal: AbortSignal, deps: UptimeDeps = realDeps) {
  const settings = await getSettings<MonitoringSettings>(db, workspaceId, "monitoring");
  const config = mergeConfig(settings, []);
  const limit = pLimit(settings.concurrency);
  const seen = new Map<string, { state: "up" | "blocked" | "down" | "unsure"; reason: string; answered: boolean }>();
  let pending = urls;
  for (let attempt = 1; pending.length; attempt++) {
    await Promise.all(pending.map((url) => limit(async () => {
      signal.throwIfAborted();
      const results = await probeSite({ id: "", workspaceId, domain: new URL(url).hostname, url }, { ...deps, config, active: ADDRESS_CHECKS, previous: {}, signal });
      const bad = Object.values(results).find((r) => r.status === "fail");
      const answered = !!results.http?.httpStatus;
      // A staging site behind a password answers, and that is all we want to know.
      if (results.http?.httpStatus === 401) seen.set(url, { state: "up", reason: "It asks for a password", answered });
      else if (bad) seen.set(url, { state: "down", reason: bad.details, answered });
      else seen.set(url, results.http?.status === "blocked" ? { state: "blocked", reason: results.http.error ?? "", answered } : { state: "up", reason: "", answered });
    })));
    pending = pending.filter((url) => seen.get(url)!.state === "down");
    if (!pending.length || attempt > settings.retries) break;
    await sleep(deps.retryDelayMs, undefined, { signal });
  }
  if (pending.some((url) => !seen.get(url)!.answered) && !(await networkWorks(settings.controlUrls, deps.get, signal))) {
    for (const url of pending) if (!seen.get(url)!.answered) seen.set(url, { state: "unsure", reason: "", answered: false });
  }
  return new Map([...seen].map(([url, { state, reason }]) => [url, { state, reason }]));
}

const KEEP_DAYS = LOAD_DAYS;

/** `check_results` only. Incidents and events are the history. */
export async function cleanupResults({ workspaceId }: JobContext, now = new Date()): Promise<JobResult> {
  const deleted = await db
    .delete(checkResults)
    .where(and(eq(checkResults.workspaceId, workspaceId), lt(checkResults.at, new Date(now.getTime() - KEEP_DAYS * 86_400_000))));
  return { processed: deleted.rowCount ?? 0, errors: [] };
}
