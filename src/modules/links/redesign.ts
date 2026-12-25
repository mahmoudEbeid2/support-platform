import { and, asc, desc, eq, inArray, isNull, max, sql } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import { emitEvent } from "@/core/events/service";
import { runHooks } from "@/core/modules/hooks";
import { can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { peopleWho } from "@/core/recipients/people";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { emptyToNull, optionalHttpUrl, optionalUuid, uuid } from "@/core/validation";
import { findLink, linkScope, mayDo } from "./access";

import type { Link } from "./news";
import { MAX_PAGES, PAGE_STATUS_LABELS, PAGE_STATUSES, type PageStatus } from "./redesign-status";
import { links, linkVersions, redesignPages, redesigns } from "./schema";

type Redesign = typeof redesigns.$inferSelect;
type Page = typeof redesignPages.$inferSelect;
const NAME = sql<string | null>`coalesce(nullif(${users.name}, ''), ${users.email})`;

/* ---------- Reading ---------- */

/** The one that is running, or else the last one. Null when there never was one. */
export async function getRedesign(user: CurrentUser, siteId: string, o: { running?: boolean } = {}) {
  if (!can(user, "links.read", { siteId })) throw new ForbiddenError();
  const [row] = await db
    .select({ r: redesigns, owner: NAME }).from(redesigns).leftJoin(users, eq(users.id, redesigns.ownerId))
    .where(and(eq(redesigns.workspaceId, user.workspace.id), eq(redesigns.siteId, siteId), o.running ? eq(redesigns.status, "running") : undefined))
    .orderBy(sql`${redesigns.status} = 'running' desc`, desc(redesigns.createdAt)).limit(1);
  if (!row) return null;
  const pages = await db.select({ p: redesignPages, assignee: NAME }).from(redesignPages).leftJoin(users, eq(users.id, redesignPages.assigneeId)).where(eq(redesignPages.redesignId, row.r.id)).orderBy(asc(redesignPages.position), asc(redesignPages.createdAt));
  const ids = pages.flatMap(({ p }) => p.linkId ?? []);
  const designs = ids.length
    ? await db.select({ id: links.id, name: links.name, url: linkVersions.url, number: linkVersions.number }).from(links).innerJoin(linkVersions, and(eq(linkVersions.linkId, links.id), eq(linkVersions.isCurrent, true))).where(and(inArray(links.id, ids), linkScope(user)))
    : [];
  const { id, title, status, dueOn, ownerId, endedAt, createdAt } = row.r;
  return {
    id, siteId, title, status, dueOn, endedAt, createdAt, owner: row.owner, ownerId,
    live: pages.filter(({ p }) => p.status === "live").length,
    pages: pages.map(({ p, assignee }) => ({
      id: p.id, name: p.name, url: p.currentUrl, status: p.status, notes: p.notes, assigneeId: p.assigneeId, assignee, linkId: p.linkId,
      design: designs.find((d) => d.id === p.linkId) ?? null,
    })),
    canManage: mayDo(user, "manage", siteId),
  };
}
export type RedesignView = NonNullable<Awaited<ReturnType<typeof getRedesign>>>;

/** The pages a design can be for, on all sites that are being redesigned. */
export async function openPages(user: CurrentUser) {
  if (!can(user, "links.manage")) return [];
  return db
    .select({ id: redesignPages.id, name: redesignPages.name, siteId: redesigns.siteId, linkId: redesignPages.linkId })
    .from(redesignPages).innerJoin(redesigns, eq(redesigns.id, redesignPages.redesignId)).innerJoin(sites, eq(sites.id, redesigns.siteId))
    .where(and(eq(redesigns.status, "running"), siteScope(user), isNull(sites.archivedAt)))
    .orderBy(asc(redesignPages.position), asc(redesignPages.createdAt));
}

/** Who can work on it: everyone who sees the links of the site. */
export async function redesignPeople(user: CurrentUser, siteId: string) {
  if (!mayDo(user, "manage", siteId)) return [];
  return (await peopleWho(db, user.workspace.id, "links.read", siteId)).map(({ id, name }) => ({ id, name }));
}

/* ---------- Writing ---------- */

const day = z.preprocess(emptyToNull, z.iso.date().nullable());
const pageFields = z.object({ name: z.string().trim().min(1, "Enter a name").max(120), currentUrl: optionalHttpUrl });
export const redesignInput = z.object({ title: z.string().trim().min(1, "Enter a title").max(120), ownerId: optionalUuid, dueOn: day });
export const startInput = redesignInput.extend({ pages: z.array(pageFields).min(1, "Choose at least one page").max(MAX_PAGES) });
export const pageInput = pageFields.extend({ assigneeId: optionalUuid, linkId: optionalUuid, notes: z.string().trim().max(2000).default("") });

const target = (r: Pick<Redesign, "id" | "title">) => ({ type: "redesign", id: r.id, name: r.title });

async function assertPerson(tx: Tx, user: CurrentUser, siteId: string, id: string | null) {
  if (id && !(await peopleWho(tx, user.workspace.id, "links.read", siteId)).some((p) => p.id === id)) throw new UserError("This person doesn't see the site.");
}

async function findRedesign(tx: Tx, user: CurrentUser, id: string, o: { running?: boolean } = { running: true }) {
  const [r] = await tx.select().from(redesigns).where(and(eq(redesigns.id, uuid.parse(id)), eq(redesigns.workspaceId, user.workspace.id))).for("update");
  if (!r || !can(user, "links.read", { siteId: r.siteId })) throw new UserError("Redesign not found.");
  if (!mayDo(user, "manage", r.siteId)) throw new ForbiddenError();
  if (o.running && r.status !== "running") throw new UserError("This redesign is over.");
  return r;
}

async function findPage(tx: Tx, user: CurrentUser, id: string) {
  const [p] = await tx.select().from(redesignPages).where(and(eq(redesignPages.id, uuid.parse(id)), eq(redesignPages.workspaceId, user.workspace.id)));
  if (!p) throw new UserError("Page not found.");
  const redesign = await findRedesign(tx, user, p.redesignId);
  // Again, now that the redesign is locked.
  const [page] = await tx.select().from(redesignPages).where(eq(redesignPages.id, id));
  if (!page) throw new UserError("Page not found.");
  return { redesign, page };
}

export async function startRedesign(user: CurrentUser, siteId: string, input: z.input<typeof startInput>) {
  const { pages, ...fields } = startInput.parse(input);
  return db.transaction(async (tx) => {
    if (!mayDo(user, "manage", uuid.parse(siteId))) throw new ForbiddenError();
    const [site] = await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.id, siteId), siteScope(user), isNull(sites.archivedAt))).for("update");
    if (!site) throw new UserError("Site not found.");
    if (await tx.$count(redesigns, and(eq(redesigns.siteId, siteId), eq(redesigns.status, "running")))) throw new UserError("A redesign is running on this site already.");
    await assertPerson(tx, user, siteId, fields.ownerId);
    const [r] = await tx.insert(redesigns).values({ ...fields, siteId, workspaceId: user.workspace.id, createdBy: user.id }).returning();
    await tx.insert(redesignPages).values(pages.map((p, position) => ({ ...p, position, redesignId: r!.id, workspaceId: user.workspace.id })));
    await logUserAction(tx, user, { action: "redesign.start", target: target(r!), data: { siteId, pages: pages.length } });
    return r!;
  });
}

export async function updateRedesign(user: CurrentUser, id: string, input: z.input<typeof redesignInput>) {
  const fields = redesignInput.parse(input);
  await db.transaction(async (tx) => {
    const r = await findRedesign(tx, user, id);
    if (fields.ownerId !== r.ownerId) await assertPerson(tx, user, r.siteId, fields.ownerId);
    await tx.update(redesigns).set(fields).where(eq(redesigns.id, id));
    await logUserAction(tx, user, { action: "redesign.update", target: target({ id, title: fields.title }), data: { siteId: r.siteId, ...diff(r as Record<string, unknown>, fields) } });
  });
}

export async function endRedesign(user: CurrentUser, id: string, to: "finished" | "stopped") {
  await db.transaction(async (tx) => {
    const r = await findRedesign(tx, user, id);
    const open = await tx.$count(redesignPages, and(eq(redesignPages.redesignId, id), sql`${redesignPages.status} <> 'live'`));
    if (to === "finished" && open) throw new UserError(`${open} page${open === 1 ? " isn't" : "s aren't"} live yet.`);
    await tx.update(redesigns).set({ status: to, endedAt: new Date() }).where(eq(redesigns.id, id));
    await logUserAction(tx, user, { action: to === "finished" ? "redesign.finish" : "redesign.stop", target: target(r), data: { siteId: r.siteId } });
  });
}

export async function addPages(user: CurrentUser, id: string, input: z.input<typeof pageFields>[]) {
  const list = z.array(pageFields).min(1).max(MAX_PAGES).parse(input);
  await db.transaction(async (tx) => {
    const r = await findRedesign(tx, user, id);
    const [last] = await tx.select({ n: max(redesignPages.position) }).from(redesignPages).where(eq(redesignPages.redesignId, id));
    if ((await tx.$count(redesignPages, eq(redesignPages.redesignId, id))) + list.length > MAX_PAGES) throw new UserError(`A redesign can have ${MAX_PAGES} pages at most.`);
    await tx.insert(redesignPages).values(list.map((p, i) => ({ ...p, position: (last?.n ?? -1) + 1 + i, redesignId: id, workspaceId: r.workspaceId })));
    await logUserAction(tx, user, { action: "redesign.pages", target: target(r), data: { siteId: r.siteId, added: list.map((p) => p.name) } });
  });
}

export async function removePage(user: CurrentUser, pageId: string) {
  await db.transaction(async (tx) => {
    const { redesign: r, page } = await findPage(tx, user, pageId);
    if (page.liveAt) throw new UserError("It went live as a part of this redesign, so it stays.");
    await tx.delete(redesignPages).where(eq(redesignPages.id, pageId));
    await logUserAction(tx, user, { action: "redesign.pages", target: target(r), data: { siteId: r.siteId, removed: [page.name] } });
  });
}

/** The name, the people and the design. A design for a page that waits for one moves it on. */
export async function updatePage(user: CurrentUser, pageId: string, input: z.input<typeof pageInput>) {
  const { linkId, ...fields } = pageInput.parse(input);
  await db.transaction(async (tx) => {
    const { redesign: r, page } = await findPage(tx, user, pageId);
    if (fields.assigneeId !== page.assigneeId) await assertPerson(tx, user, r.siteId, fields.assigneeId);
    await tx.update(redesignPages).set(fields).where(eq(redesignPages.id, pageId));
    await logUserAction(tx, user, { action: "redesign.page", target: { type: "redesign_page", id: pageId, name: fields.name }, data: { siteId: r.siteId, ...diff(page as Record<string, unknown>, fields) } });
    if (linkId === page.linkId) return;
    if (linkId) await attachDesign(tx, user, pageId, await findLink(tx, user, linkId));
    else await tx.update(redesignPages).set({ linkId: null }).where(eq(redesignPages.id, pageId));
  });
}

/** This is the design of that page. */
export async function attachDesign(tx: Tx, user: CurrentUser, pageId: string, link: Link) {
  const { redesign, page } = await findPage(tx, user, pageId);
  if (link.siteId && link.siteId !== redesign.siteId) throw new UserError("This page is of another site.");
  await tx.update(redesignPages).set({ linkId: link.id }).where(eq(redesignPages.id, pageId));
  if (page.status === "waiting_design") await move(tx, user, redesign, page, "design_received");
}

export async function setPageStatus(user: CurrentUser, pageId: string, to: PageStatus) {
  const status = z.enum(PAGE_STATUSES).parse(to);
  await db.transaction(async (tx) => {
    const { redesign, page } = await findPage(tx, user, pageId);
    if (page.status !== status) await move(tx, user, redesign, page, status);
  });
}

async function move(tx: Tx, user: CurrentUser, r: Redesign, page: Page, status: PageStatus) {
  const firstLive = status === "live" && !page.liveAt;
  const now = new Date();
  await tx.update(redesignPages).set({ status, ...(firstLive && { liveAt: now }) }).where(eq(redesignPages.id, page.id));
  await logUserAction(tx, user, { action: "redesign.status", target: { type: "redesign_page", id: page.id, name: page.name }, data: { siteId: r.siteId, status: { from: PAGE_STATUS_LABELS[page.status], to: PAGE_STATUS_LABELS[status] } } });
  await emitEvent(tx, {
    workspaceId: r.workspaceId, siteId: r.siteId, module: "links",
    // Built, so the design team looks at it like at a design.
    type: status === "implemented" ? "links.page_to_review" : "links.page_status",
    dedupeKey: `links.page:${crypto.randomUUID()}`, except: user.id,
    payload: { siteId: r.siteId, page: page.name, status, redesign: r.title, who: user.name || user.email, url: page.currentUrl },
  });
  if (firstLive) {
    await runHooks(tx, r.workspaceId, "workDone", {
      workspaceId: r.workspaceId, siteId: r.siteId, type: "design", title: `New design live: ${page.name}`, description: r.title, source: "redesign", authorId: user.id, at: now,
      links: page.currentUrl ? [{ label: page.name, url: page.currentUrl }] : [],
    });
  }
}

