import { and, eq, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/core/db/client";
import { silently } from "@/core/events/silent";
import { describeError, safeFetch } from "@/core/http/safe-fetch";
import { groupReady, readyTitle, SITE_READY } from "@/core/inbox/group";
import { addToInbox } from "@/core/inbox/service";
import { signal as tell } from "@/core/live/signal";
import type { JobContext, JobResult, OnboardStep, OnboardSteps } from "@/core/modules/types";
import { workspaceModules } from "@/core/workspaces/schema";
import { discoverSite } from "../discovery";
import { refreshIcon } from "../icons";
import { siteOnboarding, sites } from "../schema";
import { shortName } from "../short-name";
import { failedParts, isOpen, ONBOARD_PARTS, PART_KEYS, type OnboardPart, type PartState } from "./parts";
import { patch } from "./service";

const PART_MS = 5 * 60_000;
/** The new-site page looked just before the site was saved. */
const FRESH_MS = 10 * 60_000;

export interface OnboardDeps { discover: typeof discoverSite; icon: typeof refreshIcon }

/** What we find fills what is still empty. What people wrote stays. */
async function findBasics(site: typeof sites.$inferSelect, discover: typeof discoverSite, signal: AbortSignal) {
  if (site.discovery && Date.now() - Date.parse(site.discovery.at) < FRESH_MS) return;
  const d = await discover(site.domain, { get: (url, o) => safeFetch(url, { ...o, signal }) });
  signal.throwIfAborted();
  await db.update(sites).set({
    discovery: d, finalHost: d.finalHost ?? site.finalHost,
    // An import without names: the domain stands there until now.
    ...(d.reachable && !site.discovery && site.name === site.domain && { name: shortName({ ...d, domain: site.domain }) }),
    ...(d.reachable && !site.platform && { platform: d.platform, hasWoocommerce: site.hasWoocommerce || d.hasWoocommerce }),
    ...(!site.sitemapUrl && d.sitemapUrl && { sitemapUrl: d.sitemapUrl }),
  }).where(eq(sites.id, site.id));
}

/** Everything about one site, at once. One part that fails doesn't stop the others, and nobody is alerted. */
export async function runOnboarding({ workspaceId, siteId, signal }: JobContext, modules: { key: string; onboard?: OnboardSteps }[], deps: OnboardDeps = { discover: discoverSite, icon: refreshIcon }): Promise<JobResult> {
  const [found] = await db.select({ site: sites, row: siteOnboarding }).from(siteOnboarding).innerJoin(sites, eq(sites.id, siteOnboarding.siteId)).where(and(eq(siteOnboarding.siteId, siteId!), eq(siteOnboarding.workspaceId, workspaceId), isNull(siteOnboarding.finishedAt)));
  // A second run of the same finds nothing to do.
  if (!found) return { processed: 0, errors: [] };
  const { site, row } = found;
  const mine = and(eq(siteOnboarding.siteId, site.id), eq(siteOnboarding.run, row.run));
  if (site.archivedAt) {
    await db.update(siteOnboarding).set({ finishedAt: new Date(), notified: true }).where(mine);
    return { processed: 0, errors: [] };
  }
  const on = new Set((await db.select({ key: workspaceModules.module }).from(workspaceModules).where(and(eq(workspaceModules.workspaceId, workspaceId), eq(workspaceModules.enabled, true)))).map((m) => m.key));
  const steps = modules.filter((m) => m.key === "core" || on.has(m.key));
  // One that says "running" was cut off by a restart: the queue never runs two of one site at once.
  const todo = PART_KEYS.filter((k) => isOpen(row.parts[k]));
  const errors: JobResult["errors"] = [];

  const mark = (part: OnboardPart, state: PartState) => db.transaction(async (tx) => {
    await tx.update(siteOnboarding).set({ parts: patch(part, state) }).where(mine);
    await tell(tx, { w: workspaceId, t: "onboarding", site: site.id });
  });
  const basics = todo.includes("site") || todo.includes("content") ? findBasics(site, deps.discover, signal) : Promise.resolve();
  // The part that needs it says so.
  basics.catch(() => undefined);

  const own: OnboardSteps = {
    site: async () => {
      await basics;
      // A site without an icon isn't a problem.
      await deps.icon(site).catch((err: Error) => console.error("site icon", err.message));
    },
  };
  const run = async (part: OnboardPart, first: Promise<unknown>) => {
    await first;
    await mark(part, { status: "running" });
    const timeout = AbortSignal.timeout(PART_MS);
    const ctx = { workspaceId, siteId: site.id, signal: AbortSignal.any([signal, timeout]) };
    try {
      const work = [own[part], ...steps.map((m) => m.onboard?.[part])].filter((s): s is OnboardStep => !!s);
      await Promise.race([
        silently(() => Promise.all(work.map((step) => step(ctx)))),
        new Promise<never>((_, reject) => ctx.signal.addEventListener("abort", () => reject(new Error("It took too long")), { once: true })),
      ]);
      await mark(part, { status: "done" });
      return true;
    } catch (err) {
      // The worker stops. The rest is done after the restart.
      signal.throwIfAborted();
      const message = (timeout.aborted ? "It took too long" : describeError(err)).slice(0, 300);
      errors.push({ siteId: site.id, message: `${site.domain}, ${ONBOARD_PARTS[part].label}: ${message}` });
      await mark(part, { status: "failed", error: message });
      return false;
    }
  };

  const started = new Map<OnboardPart, Promise<boolean>>();
  const settled = (...parts: OnboardPart[]) => Promise.allSettled(parts.map((p) => started.get(p)));
  for (const part of todo) {
    // The pages need the platform and the sitemap, the accounts need the providers.
    const first = part === "content" ? basics.catch(() => undefined) : part === "accounts" ? settled("domain", "dns") : Promise.resolve();
    started.set(part, run(part, first));
  }
  const results = await Promise.allSettled(started.values());
  signal.throwIfAborted();
  const broken = results.find((r) => r.status === "rejected");
  if (broken) throw broken.reason;
  await db.transaction((tx) => finish(tx, site, row.run));
  return { processed: results.length - errors.length, errors };
}

async function finish(tx: Tx, site: typeof sites.$inferSelect, run: string) {
  const [row] = await tx.select().from(siteOnboarding).where(and(eq(siteOnboarding.siteId, site.id), eq(siteOnboarding.run, run))).for("update");
  // Someone pressed "Try again" meanwhile, and that is queued.
  if (!row || PART_KEYS.some((k) => isOpen(row.parts[k]))) return;
  await tx.update(siteOnboarding).set({ finishedAt: new Date(), notified: true }).where(eq(siteOnboarding.siteId, site.id));
  await tell(tx, { w: site.workspaceId, t: "onboarding", site: site.id });
  if (row.notified || !row.startedBy) return;
  const news = { workspaceId: site.workspaceId, userId: row.startedBy, permission: "core.sites.read", kind: SITE_READY, category: "system" as const };
  if (!row.batch) {
    const failed = failedParts(row.parts).map((k) => ONBOARD_PARTS[k].label);
    await addToInbox(tx, [{ ...news, siteId: site.id, title: readyTitle(1), body: failed.length ? `Not everything worked: ${failed.join(", ")}. You can try again on the site page.` : "The checks, the domain, the pages and the rest are there.", href: `/sites/${site.id}` }]);
    return groupReady(tx, site.workspaceId, row.startedBy);
  }
  // One message for a whole import, from the site that finishes last.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${row.batch}))`);
  const list = await tx.select({ told: siteOnboarding.notified, parts: siteOnboarding.parts }).from(siteOnboarding).where(eq(siteOnboarding.batch, row.batch));
  if (list.some((s) => !s.told)) return;
  const bad = list.filter((s) => failedParts(s.parts).length).length;
  await addToInbox(tx, [{ ...news, title: readyTitle(list.length), body: `${list.length} imported site${list.length === 1 ? "" : "s"}${bad ? `. Something didn't work on ${bad} of them, their pages say what.` : ""}`, href: "/sites" }]);
  await groupReady(tx, site.workspaceId, row.startedBy);
}
