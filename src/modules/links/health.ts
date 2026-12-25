import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import pLimit from "p-limit";
import { db } from "@/core/db/client";
import { closeEvents } from "@/core/events/service";
import { safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import type { JobError } from "@/core/jobs/schema";
import type { JobContext, JobResult } from "@/core/modules/types";
import { sites } from "@/core/sites/schema";
import type { HealthState } from "./constants";
import { figmaProject } from "./figma";
import { savePicture } from "./files";
import { tell, type Link } from "./news";
import { fetchPicture, look, nextHealth, type Look } from "./preview";
import { linkFiles, links, linkVersions } from "./schema";

/** `unsure`: our own network fails, so it says nothing about the address. */
export interface Answer { state: "up" | "blocked" | "down" | "unsure"; reason: string }
/** The uptime checks of the sites, for any address. From the monitoring module. */
export type Probe = (workspaceId: string, urls: string[], signal: AbortSignal) => Promise<Map<string, Answer>>;

interface Target { link: Link; versionId: string; url: string }

/** The links that count: not archived, and of a site we still look after. */
async function targets(workspaceId: string, staging: boolean, o: { siteId?: string; linkId?: string }): Promise<Target[]> {
  return (await db
    .select({ link: links, versionId: linkVersions.id, url: linkVersions.url, archived: sites.archivedAt, status: sites.status })
    .from(links)
    .innerJoin(linkVersions, and(eq(linkVersions.linkId, links.id), eq(linkVersions.isCurrent, true)))
    .leftJoin(sites, eq(sites.id, links.siteId))
    .where(and(eq(links.workspaceId, workspaceId), ne(links.status, "archived"), staging ? eq(links.type, "staging") : ne(links.type, "staging"), o.siteId ? eq(links.siteId, o.siteId) : undefined, o.linkId ? eq(links.id, o.linkId) : undefined))
    .orderBy(links.createdAt))
    .filter((r) => !r.archived && !(staging && r.status === "paused"));
}

/** Saves what we saw, and tells people when it changed. False: someone changed the link meanwhile. */
async function save(t: Target, now: Date, judge: (l: Link) => { health: HealthState; healthFailures: number; note: string }) {
  return db.transaction(async (tx) => {
    const [link] = await tx.select().from(links).where(eq(links.id, t.link.id)).for("update");
    const [version] = await tx.select({ url: linkVersions.url }).from(linkVersions).where(and(eq(linkVersions.linkId, t.link.id), eq(linkVersions.isCurrent, true)));
    if (!link || link.status === "archived" || link.type !== t.link.type || version?.url !== t.url) return false;
    const { health, healthFailures, note } = judge(link);
    const [broke, works] = [health === "broken" && link.health !== "broken", health === "ok" && link.health === "broken"];
    // Without a new "updated" date: nobody changed it.
    await tx.update(links).set({ health, healthFailures, healthNote: note || null, healthCheckedAt: now, brokenSince: health === "broken" ? (link.brokenSince ?? now) : null, updatedAt: link.updatedAt }).where(eq(links.id, link.id));
    if (health !== "broken" && link.health === "broken") await closeLinkEvents(tx, link);
    const staging = link.type === "staging";
    if (broke) await tell(tx, link, staging ? "staging_down" : "stopped_opening", { actorId: null, title: staging ? `${link.name} is down` : `${link.name} stopped opening`, payload: { reason: note, since: now.toISOString() } });
    if (works) await tell(tx, link, staging ? "staging_up" : "opens_again", { actorId: null, title: staging ? `${link.name} is back` : `${link.name} opens again`, payload: { since: link.brokenSince?.toISOString() } });
    return true;
  });
}

/** What was open about its address is over. */
export const closeLinkEvents = (tx: Parameters<typeof closeEvents>[0], link: Pick<Link, "id" | "workspaceId">) =>
  closeEvents(tx, { workspaceId: link.workspaceId, module: "links", types: ["links.stopped_opening", "links.staging_down"], payload: { linkId: link.id } });

const hostOf = (url: string) => new URL(url).hostname;

/** Once a day: does every link still open? Also fetches the pictures that are missing. */
export async function checkLinks({ workspaceId, siteId, signal }: JobContext, o: { linkId?: string; get?: Fetcher; now?: Date } = {}): Promise<JobResult> {
  const { get = safeFetch, now = new Date() } = o;
  const list = await targets(workspaceId, false, { siteId, linkId: o.linkId });
  if (!list.length) return { processed: 0, errors: [] };
  const errors: JobError[] = [];
  const seen = new Map<Target, Look>();
  const limit = pLimit(6);
  // One at a time for each company, so nobody takes us for an attack.
  const byHost = new Map<string, Target[]>();
  for (const t of list) byHost.set(hostOf(t.url), [...(byHost.get(hostOf(t.url)) ?? []), t]);
  await Promise.all([...byHost.values()].map((of) => limit(async () => {
    for (const t of of) {
      signal.throwIfAborted();
      seen.set(t, await look(t.url, (url, x) => get(url, { ...x, signal })));
    }
  })));
  signal.throwIfAborted();
  // Nothing at all answers: that is us, not them.
  const answers = [...seen.values()];
  if (answers.length >= 3 && answers.every((a) => a.opens === "down" || (a.opens === "gone" && /ENOTFOUND|EAI_AGAIN/.test(a.note)))) {
    return { processed: 0, errors: [{ message: `None of the ${answers.length} links answered, so the network of the server is the likely reason. Nothing was changed.` }] };
  }
  const withPicture = new Set((await db.select({ id: linkFiles.versionId }).from(linkFiles).where(and(eq(linkFiles.role, "thumb"), inArray(linkFiles.versionId, list.map((t) => t.versionId))))).map((f) => f.id));
  let processed = 0;
  for (const [t, a] of seen) {
    try {
      const saved = await save(t, now, (l) => ({ ...nextHealth(l, a.opens), note: a.note }));
      if (saved && a.opens === "ok" && !withPicture.has(t.versionId)) {
        const picture = await fetchPicture(t.url, a.image, get);
        if (picture) await savePicture(workspaceId, null, picture, { linkId: t.link.id, versionId: t.versionId });
      }
      const { file, project } = t.link.sourceMeta;
      if (saved && t.link.source === "figma" && file && !project) {
        const found = await figmaProject(file, get);
        if (found) await db.update(links).set({ sourceMeta: { ...t.link.sourceMeta, project: found }, updatedAt: t.link.updatedAt }).where(and(eq(links.id, t.link.id), eq(links.sourceMeta, t.link.sourceMeta)));
      }
      processed++;
    } catch (err) {
      errors.push({ siteId: t.link.siteId ?? undefined, message: `${t.link.name}: ${(err as Error).message}` });
    }
  }
  return { processed, errors };
}

/** Staging sites are looked at as often as the sites, and in the same way. */
export async function checkStaging({ workspaceId, siteId, signal }: JobContext, probe: Probe, o: { linkId?: string; now?: Date } = {}): Promise<JobResult> {
  const list = await targets(workspaceId, true, { siteId, linkId: o.linkId });
  if (!list.length) return { processed: 0, errors: [] };
  const answers = await probe(workspaceId, [...new Set(list.map((t) => t.url))], signal);
  let processed = 0;
  for (const t of list) {
    const a = answers.get(t.url);
    if (!a || a.state === "unsure") continue;
    await save(t, o.now ?? new Date(), () => (a.state === "down" ? { health: "broken", healthFailures: 1, note: a.reason } : { health: a.state === "up" ? "ok" : "private", healthFailures: 0, note: a.reason }));
    processed++;
  }
  return { processed, errors: [] };
}

/** Right after it was added or changed, so nobody has to wait a day to know. */
export async function checkOne(workspaceId: string, linkId: string, probe: Probe) {
  const [link] = await db.select({ type: links.type }).from(links).where(and(eq(links.id, linkId), isNull(links.healthCheckedAt)));
  if (!link) return;
  const ctx = { workspaceId, signal: AbortSignal.timeout(90_000) };
  await (link.type === "staging" ? checkStaging(ctx, probe, { linkId }) : checkLinks(ctx, { linkId }));
}
