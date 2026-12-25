import { and, asc, desc, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import type { Fetcher } from "@/core/http/safe-fetch";
import { runHooks } from "@/core/modules/hooks";
import { can, type CurrentUser } from "@/core/permissions/can";
import { iconSrc } from "@/core/sites/icons";
import { siteScope } from "@/core/permissions/scope";
import { siteIcons, sites } from "@/core/sites/schema";
import { teams } from "@/core/teams/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { httpUrl, optionalUuid, uuid } from "@/core/validation";
import { findLink, linkScope, mayDo } from "./access";
import { LINK_KINDS, LINK_STATUSES, MAX_NOTE, type FileRole, type LinkStatus } from "./constants";
import { placeFiles, savePicture } from "./files";
import { closeLinkEvents } from "./health";
import { tell, type Link } from "./news";
import { fetchPicture, look } from "./preview";
import { linkAccess, linkFiles, links, linkVersions } from "./schema";
import { figmaProject } from "./figma";
import { detectSource, kindOf, SOURCE_INFO } from "./source";

type Version = typeof linkVersions.$inferSelect;
const NAME = sql<string | null>`coalesce(nullif(${users.name}, ''), ${users.email})`;

/* ---------- Reading ---------- */

export async function listLinks(user: CurrentUser, f: { siteId?: string; id?: string } = {}) {
  if (!can(user, "links.read", f.siteId ? { siteId: f.siteId } : undefined)) throw new ForbiddenError();
  const rows = await db
    .select({ link: links, by: NAME, site: sites.name, domain: sites.domain, icon: siteIcons.version, archivedSite: sites.archivedAt })
    .from(links)
    .leftJoin(users, eq(users.id, links.createdBy))
    .leftJoin(sites, eq(sites.id, links.siteId))
    .leftJoin(siteIcons, eq(siteIcons.siteId, links.siteId))
    .where(and(linkScope(user), f.siteId ? eq(links.siteId, f.siteId) : isNull(sites.archivedAt), f.id ? eq(links.id, f.id) : undefined))
    .orderBy(desc(links.isPinned), desc(links.updatedAt));
  if (!rows.length) return [];
  const ids = rows.map((r) => r.link.id);
  const [versions, thumbs] = await Promise.all([
    db.select({ v: linkVersions, by: NAME }).from(linkVersions).leftJoin(users, eq(users.id, linkVersions.createdBy)).where(inArray(linkVersions.linkId, ids)).orderBy(desc(linkVersions.number)),
    db.select({ id: linkFiles.id, versionId: linkFiles.versionId }).from(linkFiles).where(and(inArray(linkFiles.linkId, ids), eq(linkFiles.role, "thumb"))),
  ]);
  return rows.map(({ link: l, by, site, domain, icon }) => {
    const mine = versions.filter((x) => x.v.linkId === l.id);
    const current = mine.find((x) => x.v.isCurrent) ?? mine[0]!;
    return {
      id: l.id, siteId: l.siteId, type: l.type, name: l.name, status: l.status, isPinned: l.isPinned, private: l.private, source: l.source, sourceMeta: l.sourceMeta, sourceAccountId: l.sourceAccountId,
      health: l.health, healthNote: l.healthNote, healthCheckedAt: l.healthCheckedAt, brokenSince: l.brokenSince, createdAt: l.createdAt, createdBy: by,
      site: l.siteId ? { id: l.siteId, name: site!, domain: domain!, icon: iconSrc(l.siteId, icon) } : null,
      thumb: thumbs.find((t) => t.versionId === current.v.id)?.id ?? null,
      url: current.v.url,
      version: { id: current.v.id, number: current.v.number, note: current.v.note, at: current.v.createdAt, by: current.by },
      versions: mine.length,
      /** A newer one that someone has to look at. */
      waiting: mine.find((x) => x.v.review === "waiting")?.v.number ?? null,
      canManage: mayDo(user, "manage", l.siteId),
    };
  });
}
export type LinkView = Awaited<ReturnType<typeof listLinks>>[number];

/** One link with everything that happened to it. */
export async function getLink(user: CurrentUser, id: string) {
  await findLink(db, user, id);
  const [[view], versions, files, access] = await Promise.all([
    listLinks(user, { id }),
    db.select({ v: linkVersions, by: NAME }).from(linkVersions).leftJoin(users, eq(users.id, linkVersions.createdBy)).where(eq(linkVersions.linkId, id)).orderBy(desc(linkVersions.number)),
    db.select({ id: linkFiles.id, versionId: linkFiles.versionId, role: linkFiles.role }).from(linkFiles).where(eq(linkFiles.linkId, id)),
    db.select({ userId: linkAccess.userId, teamId: linkAccess.teamId }).from(linkAccess).where(eq(linkAccess.linkId, id)),
  ]);
  if (!view) throw new UserError("Link not found.");
  const file = (versionId: string, role: FileRole) => files.find((f) => f.versionId === versionId && f.role === role)?.id ?? null;
  return {
    ...view,
    history: versions.map(({ v, by }) => ({ id: v.id, number: v.number, url: v.url, note: v.note, isCurrent: v.isCurrent, review: v.review, ticketNumber: v.ticketNumber, at: v.createdAt, by, thumb: file(v.id, "thumb"), before: file(v.id, "before"), after: file(v.id, "after") })),
    access: { userIds: access.flatMap((a) => a.userId ?? []), teamIds: access.flatMap((a) => a.teamId ?? []) },
  };
}
export type LinkDetails = Awaited<ReturnType<typeof getLink>>;

/** For the dialogs: the sites someone may add links to, and who a private link can be given to. */
export async function linkOptions(user: CurrentUser) {
  if (!can(user, "links.manage")) return null;
  const [siteList, people, teamList] = await Promise.all([
    db.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(and(siteScope(user), isNull(sites.archivedAt))).orderBy(asc(sites.name)),
    db.select({ id: users.id, name: sql<string>`coalesce(nullif(${users.name}, ''), ${users.email})` }).from(workspaceMembers).innerJoin(users, eq(users.id, workspaceMembers.userId)).where(and(eq(workspaceMembers.workspaceId, user.workspace.id), eq(workspaceMembers.status, "active"), isNull(users.disabledAt))).orderBy(asc(users.name)),
    db.select({ id: teams.id, name: teams.name }).from(teams).where(eq(teams.workspaceId, user.workspace.id)).orderBy(asc(teams.name)),
  ]);
  return { sites: siteList, withoutSite: mayDo(user, "manage", null), people, teams: teamList };
}
export type LinkOptions = NonNullable<Awaited<ReturnType<typeof linkOptions>>>;

/** What a pasted address is. The picture waits for the dialog to be saved. */
export async function previewLink(user: CurrentUser, address: string, o: { get?: Fetcher; picture?: boolean } = {}) {
  if (!can(user, "links.manage")) throw new ForbiddenError();
  const url = httpUrl.parse(address);
  const source = detectSource(url)!;
  const seen = await look(url, o.get);
  const picture = o.picture !== false && seen.opens === "ok" ? await fetchPicture(url, seen.image, o.get) : null;
  const project = source.key === "figma" && source.meta.file ? await figmaProject(source.meta.file, o.get) : null;
  return { url, source: source.key, meta: { ...source.meta, ...(project && { project }) }, type: kindOf(source, url), title: seen.title, opens: seen.opens, note: seen.note, thumb: picture && (await savePicture(user.workspace.id, user.id, picture)) };
}
export type LinkPreview = Awaited<ReturnType<typeof previewLink>>;

/* ---------- Writing ---------- */

const note = z.string().trim().max(MAX_NOTE).default("");
const files = { before: optionalUuid.default(null), after: optionalUuid.default(null) };
export const linkInput = z.object({
  siteId: optionalUuid,
  type: z.enum(LINK_KINDS),
  name: z.string().trim().min(1, "Enter a name").max(120),
  status: z.enum(["current", "in_review"]).default("current"),
  isPinned: z.boolean().default(false),
  private: z.boolean().default(false),
  sourceAccountId: optionalUuid.default(null),
});
export const newLinkInput = linkInput.extend({ url: httpUrl, note, thumb: optionalUuid.default(null), ...files, logWork: z.boolean().default(false) });
export const versionInput = z.object({ url: httpUrl, note, thumb: optionalUuid.default(null), ...files, makeCurrent: z.boolean().default(true), review: z.boolean().default(false), logWork: z.boolean().default(false) });

export interface About { ticket?: { id: string; number: number } | null; /** What else has to be saved with it, or not at all. */ also?: (tx: Tx, link: Link, version: Version) => Promise<void> }

const target = (l: Pick<Link, "id" | "name">) => ({ type: "link", id: l.id, name: l.name });
const at = (l: Pick<Link, "siteId">) => (l.siteId ? { siteId: l.siteId } : {});

async function assertSite(tx: Tx, user: CurrentUser, siteId: string | null) {
  if (!mayDo(user, "manage", siteId)) throw siteId || !can(user, "links.manage") ? new ForbiddenError() : new UserError("Choose a site.");
  if (!siteId) return;
  const [site] = await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.id, siteId), siteScope(user), isNull(sites.archivedAt)));
  if (!site) throw new UserError("Site not found.");
}

/** Only one design with this name is the current one. The others are kept, but leave the list. */
async function makeRoom(tx: Tx, user: CurrentUser, l: Pick<Link, "siteId" | "name" | "type"> & { id?: string }) {
  if (l.type !== "design") return;
  // Two people can press at the same time.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`links:${user.workspace.id}:${l.siteId}:${l.name.toLowerCase()}`}, 0))`);
  const old = await tx
    .update(links)
    .set({ status: "archived", archivedAt: new Date() })
    .where(and(eq(links.workspaceId, user.workspace.id), l.siteId ? eq(links.siteId, l.siteId) : isNull(links.siteId), eq(links.type, "design"), eq(links.status, "current"), sql`lower(${links.name}) = lower(${l.name})`, l.id ? ne(links.id, l.id) : undefined))
    .returning();
  for (const o of old) await logUserAction(tx, user, { action: "link.archive", target: target(o), data: at(o) });
}

async function logWork(tx: Tx, user: CurrentUser, l: Link, v: Version) {
  if (!l.siteId) return;
  await runHooks(tx, l.workspaceId, "workDone", {
    workspaceId: l.workspaceId, siteId: l.siteId, type: l.type === "design" || l.type === "brand" ? "design" : "other", title: `${l.name} v${v.number}`, description: v.note, source: "link",
    ticketNumber: v.ticketNumber ?? undefined, authorId: user.id, at: v.createdAt,
    // Everyone who sees the site reads the work log.
    links: l.private ? [] : [{ label: `${l.name} v${v.number}`, url: v.url }],
  });
}

export async function addLink(user: CurrentUser, input: z.input<typeof newLinkInput>, about: About = {}) {
  const { url, note: text, thumb, before, after, logWork: log, ...fields } = newLinkInput.parse(input);
  const source = detectSource(url)!;
  return db.transaction(async (tx) => {
    await assertSite(tx, user, fields.siteId);
    if (fields.status === "current") await makeRoom(tx, user, fields);
    const [link] = await tx.insert(links).values({ ...fields, workspaceId: user.workspace.id, source: source.key, sourceMeta: source.meta, createdBy: user.id }).returning();
    const [version] = await tx.insert(linkVersions).values({ workspaceId: user.workspace.id, linkId: link!.id, number: 1, url, note: text, isCurrent: true, review: fields.status === "in_review" ? "waiting" : "none", ticketId: about.ticket?.id, ticketNumber: about.ticket?.number, createdBy: user.id }).returning();
    await placeFiles(tx, user, link!.id, version!.id, { thumb, before, after });
    // Whoever adds a private one can always see it.
    if (link!.private) await tx.insert(linkAccess).values({ workspaceId: user.workspace.id, linkId: link!.id, userId: user.id });
    await logUserAction(tx, user, { action: "link.create", target: target(link!), data: { ...at(link!), type: link!.type } });
    if (fields.status === "in_review") await askReview(tx, user, link!, version!);
    if (log) await logWork(tx, user, link!, version!);
    await about.also?.(tx, link!, version!);
    return { link: link!, version: version! };
  });
}

const me = (user: CurrentUser) => user.name || user.email;
const askReview = (tx: Tx, user: CurrentUser, l: Link, v: Version) =>
  tell(tx, l, "review_requested", { actorId: user.id, title: `${l.name} v${v.number} is waiting for a review`, payload: { who: me(user), number: v.number, note: v.note } });

const editInput = linkInput.pick({ siteId: true, type: true, name: true, sourceAccountId: true });

/** Without `sourceAccountId` the account stays: not everyone sees the accounts. */
export async function updateLink(user: CurrentUser, id: string, input: z.input<typeof editInput>) {
  const { sourceAccountId, ...rest } = editInput.parse(input);
  const fields = { ...rest, ...(input.sourceAccountId !== undefined && { sourceAccountId }) };
  await db.transaction(async (tx) => {
    const before = await findLink(tx, user, id, { manage: true });
    if (fields.siteId !== before.siteId) await assertSite(tx, user, fields.siteId);
    if (before.status === "current") await makeRoom(tx, user, { ...fields, id });
    await tx.update(links).set(fields).where(eq(links.id, id));
    await logUserAction(tx, user, { action: "link.update", target: target({ id, name: fields.name }), data: { ...at(fields), ...diff(before as Record<string, unknown>, fields) } });
  });
}

/** The next version of a link: v2, v3… The older ones stay. */
export async function addVersion(user: CurrentUser, id: string, input: z.input<typeof versionInput>, about: About = {}) {
  const { url, note: text, thumb, before, after, makeCurrent: current, review, logWork: log } = versionInput.parse(input);
  return db.transaction(async (tx) => {
    const link = await findLink(tx, user, id, { manage: true });
    if (link.status === "archived") throw new UserError("Restore the link first.");
    const [last] = await tx.select({ n: sql<number>`max(${linkVersions.number})` }).from(linkVersions).where(eq(linkVersions.linkId, id));
    const [version] = await tx.insert(linkVersions).values({ workspaceId: link.workspaceId, linkId: id, number: (last?.n ?? 0) + 1, url, note: text, review: review && !current ? "waiting" : "none", ticketId: about.ticket?.id, ticketNumber: about.ticket?.number, createdBy: user.id }).returning();
    await placeFiles(tx, user, id, version!.id, { thumb, before, after });
    const now = current ? await setCurrent(tx, user, link, version!) : link;
    await tx.update(links).set({ updatedAt: new Date() }).where(eq(links.id, id));
    await logUserAction(tx, user, { action: "link.version", target: target(link), data: { ...at(link), version: version!.number } });
    if (review && !current) await askReview(tx, user, link, version!);
    else await tell(tx, link, "new_version", { actorId: user.id, title: `${link.name} has a new version: v${version!.number}`, payload: { who: me(user), number: version!.number, note: text, current } });
    if (log) await logWork(tx, user, now, version!);
    await about.also?.(tx, now, version!);
    return { link: now, version: version! };
  });
}

/** The link shows this version from now on. */
async function setCurrent(tx: Tx, user: CurrentUser, link: Link, v: Version): Promise<Link> {
  await makeRoom(tx, user, link);
  await tx.update(linkVersions).set({ isCurrent: false }).where(and(eq(linkVersions.linkId, link.id), eq(linkVersions.isCurrent, true)));
  await tx.update(linkVersions).set({ isCurrent: true }).where(eq(linkVersions.id, v.id));
  const source = detectSource(v.url)!;
  await closeLinkEvents(tx, link);
  // An account at Figma says nothing about a file on Drive.
  const moved = SOURCE_INFO[source.key].company[0] !== SOURCE_INFO[link.source].company[0];
  // It is another address, so what we knew about the old one doesn't count.
  const [after] = await tx.update(links).set({ status: "current", archivedAt: null, source: source.key, sourceMeta: source.meta, ...(moved && { sourceAccountId: null }), health: "unknown", healthFailures: 0, healthNote: null, healthCheckedAt: null, brokenSince: null }).where(eq(links.id, link.id)).returning();
  return after!;
}

async function findVersion(tx: Tx, user: CurrentUser, versionId: string) {
  const [v] = await tx.select().from(linkVersions).where(and(eq(linkVersions.id, uuid.parse(versionId)), eq(linkVersions.workspaceId, user.workspace.id)));
  if (!v) throw new UserError("Version not found.");
  const link = await findLink(tx, user, v.linkId, { manage: true });
  // Again, now that the link is locked.
  const [now] = await tx.select().from(linkVersions).where(eq(linkVersions.id, v.id));
  return { link, version: now! };
}

export async function makeCurrent(user: CurrentUser, versionId: string) {
  await db.transaction(async (tx) => {
    const { link, version } = await findVersion(tx, user, versionId);
    if (version.isCurrent && link.status === "current") return;
    await setCurrent(tx, user, link, version);
    await logUserAction(tx, user, { action: "link.current", target: target(link), data: { ...at(link), version: version.number } });
  });
}

export async function requestReview(user: CurrentUser, versionId: string) {
  await db.transaction(async (tx) => {
    const { link, version } = await findVersion(tx, user, versionId);
    if (link.status === "archived") throw new UserError("Restore the link first.");
    if (version.review === "waiting") throw new UserError("It is waiting for a review already.");
    await tx.update(linkVersions).set({ review: "waiting", reviewedBy: null, reviewedAt: null }).where(eq(linkVersions.id, version.id));
    await logUserAction(tx, user, { action: "link.review", target: target(link), data: { ...at(link), version: version.number } });
    await askReview(tx, user, link, version);
  });
}

/** It is good: this version is the current one now. */
export async function approve(user: CurrentUser, versionId: string) {
  await db.transaction(async (tx) => {
    const { link, version } = await findVersion(tx, user, versionId);
    if (version.review !== "waiting") throw new UserError("Nobody asked for a review of this version.");
    await setCurrent(tx, user, link, version);
    await tx.update(linkVersions).set({ review: "approved", reviewedBy: user.id, reviewedAt: new Date() }).where(eq(linkVersions.id, version.id));
    await logUserAction(tx, user, { action: "link.approve", target: target(link), data: { ...at(link), version: version.number } });
    await tell(tx, link, "review_done", { actorId: user.id, title: `${me(user)} approved ${link.name} v${version.number}`, payload: { who: me(user), number: version.number } });
  });
}

export async function setLinkStatus(user: CurrentUser, id: string, to: Extract<LinkStatus, "current" | "archived">) {
  z.enum(LINK_STATUSES).parse(to);
  await db.transaction(async (tx) => {
    const link = await findLink(tx, user, id, { manage: true });
    if (link.status === to) return;
    if (to === "current") await makeRoom(tx, user, link);
    await tx.update(links).set({ status: to, archivedAt: to === "archived" ? new Date() : null }).where(eq(links.id, id));
    await logUserAction(tx, user, { action: to === "archived" ? "link.archive" : "link.restore", target: target(link), data: at(link) });
    if (to === "archived") await closeLinkEvents(tx, link);
    if (to === "archived") await tell(tx, link, "archived", { actorId: user.id, title: `${me(user)} archived ${link.name}`, payload: { who: me(user) } });
  });
}

export async function setPinned(user: CurrentUser, id: string, isPinned: boolean) {
  await db.transaction(async (tx) => {
    const link = await findLink(tx, user, id, { manage: true });
    // Without a new "updated" date.
    await tx.update(links).set({ isPinned, updatedAt: link.updatedAt }).where(eq(links.id, id));
    await logUserAction(tx, user, { action: isPinned ? "link.pin" : "link.unpin", target: target(link), data: at(link) });
  });
}

export const accessInput = z.object({ private: z.boolean(), userIds: z.array(uuid).max(200), teamIds: z.array(uuid).max(50) });

/** Who sees a private link, instead of who could before. */
export async function setLinkAccess(user: CurrentUser, id: string, input: z.input<typeof accessInput>) {
  const { private: closed, ...given } = accessInput.parse(input);
  const [userIds, teamIds] = [[...new Set(given.userIds)], [...new Set(given.teamIds)]];
  await db.transaction(async (tx) => {
    const link = await findLink(tx, user, id, { manage: true });
    if (userIds.length && (await tx.$count(workspaceMembers, and(eq(workspaceMembers.workspaceId, link.workspaceId), inArray(workspaceMembers.userId, userIds)))) !== userIds.length) throw new UserError("One of the people is not a member.");
    if (teamIds.length && (await tx.$count(teams, and(eq(teams.workspaceId, link.workspaceId), inArray(teams.id, teamIds)))) !== teamIds.length) throw new UserError("Team not found.");
    await tx.delete(linkAccess).where(eq(linkAccess.linkId, id));
    const to = [...userIds.map((userId) => ({ userId, teamId: null })), ...teamIds.map((teamId) => ({ userId: null, teamId }))];
    if (closed && to.length) await tx.insert(linkAccess).values(to.map((x) => ({ ...x, workspaceId: link.workspaceId, linkId: id })));
    await tx.update(links).set({ private: closed, updatedAt: link.updatedAt }).where(eq(links.id, id));
    // Nobody can lock themselves out by accident.
    if (closed && !(await tx.$count(links, and(eq(links.id, id), linkScope(user))))) throw new UserError("Add yourself or one of your teams, or you couldn't see the link any more.");
    await logUserAction(tx, user, { action: "link.access", target: target(link), data: { ...at(link), private: { from: link.private, to: closed }, people: userIds.length, teams: teamIds.length } });
  });
}
