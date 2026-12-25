import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { webBoss, singletonKey, type JobPayload } from "@/core/jobs/boss";
import type { LiveEvent } from "@/core/live/stream";
import type { Signal } from "@/core/live/signal";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { uuid } from "@/core/validation";
import { siteOnboarding, sites } from "../schema";
import { isOpen, isPart, PART_KEYS, partsFor, type OnboardPart, type PartStates } from "./parts";

export const ONBOARD_JOB = "site.onboard";
export type Send = (queue: string, data: JobPayload, options: { singletonKey: string; priority: number }) => Promise<string | null>;
const webSend: Send = async (...a) => (await webBoss()).send(...a);

/** Writes down that a site needs its data, in the transaction that made it so. `enqueueOnboarding` starts it afterwards. */
export async function beginOnboarding(tx: Tx, user: CurrentUser, site: { id: string; workspaceId: string }, batch?: string) {
  const parts: PartStates = Object.fromEntries(partsFor(user.enabledModules).map((k) => [k, { status: "waiting" }]));
  const set = { run: crypto.randomUUID(), startedBy: user.id, startedAt: new Date(), batch: batch ?? null, parts, queuedAt: null, finishedAt: null, hiddenAt: null, notified: false };
  await tx.insert(siteOnboarding).values({ siteId: site.id, workspaceId: site.workspaceId, ...set }).onConflictDoUpdate({ target: siteOnboarding.siteId, set });
}

/** Call it after the commit. What can't be queued now is picked up by the worker, see `requeueOnboarding`. */
export async function enqueueOnboarding(siteIds: string[], send: Send = webSend) {
  if (!siteIds.length) return;
  const rows = await db.select().from(siteOnboarding).where(and(inArray(siteOnboarding.siteId, siteIds), isNull(siteOnboarding.finishedAt)));
  for (const r of rows) {
    const payload: JobPayload = { workspaceId: r.workspaceId, siteId: r.siteId, triggeredBy: r.startedBy ?? "system" };
    // One site someone waits for goes before a long import. Null: it is queued already, which is as good.
    await send(ONBOARD_JOB, payload, { singletonKey: singletonKey(payload), priority: r.batch ? 0 : 10 });
    await db.update(siteOnboarding).set({ queuedAt: new Date() }).where(and(eq(siteOnboarding.siteId, r.siteId), eq(siteOnboarding.run, r.run)));
  }
}

/** In the worker: what the web app couldn't queue, and what got lost. A second one of the same site is refused by the queue. */
export async function requeueOnboarding(send: Send, now = new Date()) {
  const ago = (seconds: number) => new Date(now.getTime() - seconds * 1000);
  const rows = await db
    .select({ id: siteOnboarding.siteId })
    .from(siteOnboarding)
    .where(and(isNull(siteOnboarding.finishedAt), or(and(isNull(siteOnboarding.queuedAt), lt(siteOnboarding.startedAt, ago(20))), lt(siteOnboarding.queuedAt, ago(3600)))))
    .limit(200);
  await enqueueOnboarding(rows.map((r) => r.id), send);
}

/** For the card on the site page. Null: nothing to show, or not for this person. */
export async function getOnboarding(user: CurrentUser, siteId: string) {
  const resource = { siteId };
  if (!can(user, "core.sites.internal", resource)) return null;
  const [row] = await db
    .select({ parts: siteOnboarding.parts, finishedAt: siteOnboarding.finishedAt, hiddenAt: siteOnboarding.hiddenAt })
    .from(siteOnboarding)
    .innerJoin(sites, eq(sites.id, siteOnboarding.siteId))
    .where(and(eq(siteOnboarding.siteId, siteId), siteScope(user), isNull(sites.archivedAt)));
  if (!row || row.hiddenAt) return null;
  const parts = PART_KEYS.flatMap((key) => { const p = row.parts[key]; return p ? [{ key, ...p }] : []; });
  if (row.finishedAt && parts.every((p) => p.status === "done")) return null;
  return { parts, running: parts.some(isOpen), canRetry: can(user, "core.sites.write", resource) };
}
export type OnboardingView = NonNullable<Awaited<ReturnType<typeof getOnboarding>>>;

async function change(user: CurrentUser, siteId: string, fn: (tx: Tx, site: typeof sites.$inferSelect, row: typeof siteOnboarding.$inferSelect | undefined) => Promise<void>) {
  uuid.parse(siteId);
  authorize(user, "core.sites.write", { siteId });
  await db.transaction(async (tx) => {
    const [site] = await tx.select().from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
    if (!site) throw new UserError("Site not found.");
    if (site.archivedAt) throw new UserError("Restore the site first.");
    const [row] = await tx.select().from(siteOnboarding).where(eq(siteOnboarding.siteId, siteId)).for("update");
    await fn(tx, site, row);
  });
}
const target = (s: { id: string; domain: string }) => ({ type: "site", id: s.id, name: s.domain });

/** "Refresh site data": everything again. */
export async function refreshSiteData(user: CurrentUser, siteId: string, send?: Send) {
  await change(user, siteId, async (tx, site, row) => {
    if (row && !row.finishedAt) throw new UserError("We are getting the data of this site already.");
    await beginOnboarding(tx, user, site);
    await logUserAction(tx, user, { action: "site.refresh", target: target(site) });
  });
  await enqueueSoon([siteId], send);
}

/** "Try again" for one part that failed. */
export async function retryPart(user: CurrentUser, siteId: string, part: string, send?: Send) {
  await change(user, siteId, async (tx, site, row) => {
    if (!row || !isPart(part) || row.parts[part]?.status !== "failed") throw new UserError("There is nothing to try again.");
    await tx.update(siteOnboarding).set({ parts: patch(part, { status: "waiting" }), finishedAt: null, queuedAt: null, hiddenAt: null }).where(eq(siteOnboarding.siteId, siteId));
    await logUserAction(tx, user, { action: "site.refresh", target: target(site), data: { part } });
  });
  await enqueueSoon([siteId], send);
}

/** Some things never work, such as the lookup of a rare domain ending. */
export async function hideOnboarding(user: CurrentUser, siteId: string) {
  await change(user, siteId, async (tx, site, row) => {
    if (!row?.finishedAt) throw new UserError("Wait until it is finished.");
    await tx.update(siteOnboarding).set({ hiddenAt: new Date() }).where(eq(siteOnboarding.siteId, siteId));
    await logUserAction(tx, user, { action: "site.refresh_hide", target: target(site) });
  });
}

/** The data is on its way either way: the worker looks for what wasn't queued. */
export const enqueueSoon = (siteIds: string[], send?: Send) => enqueueOnboarding(siteIds, send).catch((err: Error) => console.error("[onboarding] enqueue failed:", err.message));

/** In one statement, so parts that finish at the same time don't overwrite each other. */
export const patch = (part: OnboardPart, state: NonNullable<PartStates[OnboardPart]>) => sql<PartStates>`${siteOnboarding.parts} || ${JSON.stringify({ [part]: state })}::jsonb`;

/** For the live stream. */
export const onboardingNews = (user: CurrentUser, s: Extract<Signal, { t: "onboarding" }>): LiveEvent | null =>
  can(user, "core.sites.internal", { siteId: s.site }) ? { event: "onboarding", data: { siteId: s.site } } : null;
