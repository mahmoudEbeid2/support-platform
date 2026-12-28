import { and, asc, eq, ilike, inArray, isNotNull, isNull, or, type SQL } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { clients } from "@/core/clients/schema";
import { db, type Executor, type Tx } from "@/core/db/client";
import { isUniqueViolation } from "@/core/db/errors";
import { UserError } from "@/core/errors";
import { safeFetch } from "@/core/http/safe-fetch";
import { authorize, authorizeEverywhere, can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { users, workspaceMembers } from "@/core/users/schema";
import { httpUrl, optionalHttpUrl, optionalText, optionalUuid, uuid } from "@/core/validation";
import { runHooks } from "@/core/modules/hooks";
import { LINK_TYPES, RESPONSIBILITIES, responsibilitiesOf, STAGES, type Stage } from "./constants";
import { openDeletion } from "./deletion/service";
import { discoverSite, type Discovery } from "./discovery";
import { parseDomain } from "./domain";
import { iconSrc } from "./icons";
import { beginOnboarding } from "./onboarding/service";
import { shortName } from "./short-name";
import { siteAccess, siteIcons, siteLinks, sites } from "./schema";

/* ---------- Reading ---------- */

export interface SiteFilters {
  q?: string;
  clientId?: string;
  userId?: string;
  status?: "active" | "paused" | "archived";
}

export async function listSites(user: CurrentUser, f: SiteFilters = {}) {
  authorize(user, "core.sites.read");
  const where: (SQL | undefined)[] = [
    siteScope(user),
    f.status === "archived" ? isNotNull(sites.archivedAt) : isNull(sites.archivedAt),
  ];
  if (f.status === "active" || f.status === "paused") where.push(eq(sites.status, f.status));
  if (f.clientId) where.push(eq(sites.clientId, f.clientId));
  if (f.userId) {
    where.push(inArray(sites.id, db.select({ id: siteAccess.siteId }).from(siteAccess).where(eq(siteAccess.userId, f.userId))));
  }
  if (f.q) {
    const q = `%${f.q.replace(/[\\%_]/g, "\\$&")}%`;
    where.push(or(ilike(sites.name, q), ilike(sites.domain, q)));
  }
  return db
    .select({
      id: sites.id,
      name: sites.name,
      domain: sites.domain,
      url: sites.url,
      status: sites.status,
      stage: sites.stage,
      platform: sites.platform,
      hasWoocommerce: sites.hasWoocommerce,
      archivedAt: sites.archivedAt,
      client: clients.name,
    })
    .from(sites)
    .leftJoin(clients, eq(clients.id, sites.clientId))
    .where(and(...where))
    .orderBy(asc(sites.name));
}

async function findSite(ex: Executor, user: CurrentUser, siteId: string) {
  const [site] = await ex.select().from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
  // Same answer for "doesn't exist" and "not yours".
  if (!site) throw new UserError("Site not found.");
  return site;
}

export async function getSite(user: CurrentUser, siteId: string) {
  authorize(user, "core.sites.read");
  const site = await findSite(db, user, siteId);
  const internal = can(user, "core.sites.internal", { siteId });
  const [client, links, access, [icon]] = await Promise.all([
    site.clientId ? db.select({ id: clients.id, name: clients.name }).from(clients).where(eq(clients.id, site.clientId)) : [],
    internal ? db.select().from(siteLinks).where(eq(siteLinks.siteId, siteId)).orderBy(asc(siteLinks.position)) : [],
    internal
      ? db
          .select({ userId: users.id, name: users.name, email: users.email, responsibility: siteAccess.responsibility, responsibilities: siteAccess.responsibilities })
          .from(siteAccess)
          .innerJoin(users, eq(users.id, siteAccess.userId))
          .where(eq(siteAccess.siteId, siteId))
          .orderBy(asc(users.email))
      : [],
    db.select({ version: siteIcons.version }).from(siteIcons).where(eq(siteIcons.siteId, siteId)),
  ]);
  return {
    ...site,
    icon: iconSrc(siteId, icon?.version ?? null),
    notes: internal ? site.notes : "",
    legacy: internal ? site.legacy : null,
    externalId: internal ? site.externalId : null,
    client: client[0] ?? null,
    links,
    access: access.map(({ responsibility, responsibilities, ...a }) => ({ ...a, responsibilities: responsibilitiesOf({ responsibility, responsibilities }) })),
    internal,
  };
}

/** People who can be assigned to a site. */
export async function assignableUsers(user: CurrentUser) {
  authorizeEverywhere(user, "core.sites.write");
  return db
    .select({ id: users.id, name: users.name, email: users.email })
    .from(workspaceMembers)
    .innerJoin(users, eq(users.id, workspaceMembers.userId))
    .where(and(eq(workspaceMembers.workspaceId, user.workspace.id), eq(workspaceMembers.status, "active")))
    .orderBy(asc(users.email));
}

/* ---------- Writing ---------- */

export const linkInput = z.object({
  type: z.enum(LINK_TYPES),
  label: z.string().trim().max(80).default(""),
  url: httpUrl,
  color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable().default(null),
});

export const accessInput = z.object({ userId: uuid, responsibilities: z.array(z.enum(RESPONSIBILITIES)).max(RESPONSIBILITIES.length).default([]) });
type Access = z.output<typeof accessInput>;
/** The release before this one only knows `responsibility`, and nothing about renewals. */
const accessRow = ({ userId, responsibilities }: Access) => ({ userId, responsibilities: [...new Set(responsibilities)], responsibility: responsibilities.find((r) => r !== "renewals") ?? null });

export const siteInput = z.object({
  name: z.string().trim().min(1, "Enter a name").max(120),
  domain: z.string().trim().min(1, "Enter a domain"),
  url: httpUrl,
  clientId: optionalUuid,
  sitemapUrl: optionalHttpUrl,
  platform: z.enum(["wordpress", "other"]).nullable().default(null),
  hasWoocommerce: z.boolean().default(false),
  externalId: optionalText,
  notes: z.string().trim().max(20_000).default(""),
  links: z.array(linkInput).max(50).default([]),
  access: z.array(accessInput).max(100).default([]),
});
export type SiteInput = z.input<typeof siteInput>;

const duplicate = (domain: string) => new UserError(`${domain} is already in the system.`);

async function assertReferences(tx: Tx, workspaceId: string, clientId: string | null, userIds: string[]) {
  if (clientId) {
    const [c] = await tx
      .select({ id: clients.id })
      .from(clients)
      .where(and(eq(clients.id, clientId), eq(clients.workspaceId, workspaceId)));
    if (!c) throw new UserError("Client not found.");
  }
  if (new Set(userIds).size !== userIds.length) throw new UserError("A person is assigned twice.");
  if (userIds.length) {
    const found = await tx
      .select({ id: workspaceMembers.userId })
      .from(workspaceMembers)
      .where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(workspaceMembers.userId, userIds)));
    if (found.length !== userIds.length) throw new UserError("One of the assigned users is not a member.");
  }
}

async function replaceLinks(tx: Tx, workspaceId: string, siteId: string, links: z.output<typeof linkInput>[]) {
  await tx.delete(siteLinks).where(eq(siteLinks.siteId, siteId));
  if (links.length) await tx.insert(siteLinks).values(links.map((l, position) => ({ ...l, workspaceId, siteId, position })));
}

async function replaceAccess(tx: Tx, workspaceId: string, siteId: string, access: Access[]) {
  await tx.delete(siteAccess).where(eq(siteAccess.siteId, siteId));
  if (access.length) await tx.insert(siteAccess).values(access.map((a) => ({ ...accessRow(a), workspaceId, siteId })));
}

export async function createSite(
  user: CurrentUser,
  input: SiteInput,
  extra: { discovery?: Discovery | null; legacy?: Record<string, unknown>; stage?: Stage; /** Of an import. */ batch?: string; tx?: Tx } = {},
) {
  // A limited role could not see the site it just created.
  authorizeEverywhere(user, "core.sites.write");
  const { links, access, domain: rawDomain, ...fields } = siteInput.parse(input);
  const names = parseDomain(rawDomain);
  const workspaceId = user.workspace.id;
  const stage = z.enum(STAGES).parse(extra.stage ?? "live");
  try {
    return await (extra.tx ?? db).transaction(async (tx) => {
      await assertReferences(tx, workspaceId, fields.clientId, access.map((a) => a.userId));
      const [site] = await tx
        .insert(sites)
        .values({
          ...fields,
          ...names,
          workspaceId,
          finalHost: extra.discovery?.finalHost,
          discovery: extra.discovery,
          legacy: extra.legacy,
          stage,
        })
        .returning();
      await replaceLinks(tx, workspaceId, site!.id, links);
      await replaceAccess(tx, workspaceId, site!.id, access);
      await logUserAction(tx, user, { action: "site.create", target: { type: "site", id: site!.id, name: names.domain }, data: stage === "live" ? undefined : { stage } });
      await beginOnboarding(tx, user, site!, extra.batch);
      return site!;
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicate(names.domain);
    throw err;
  }
}

export async function updateSite(user: CurrentUser, siteId: string, input: SiteInput) {
  authorize(user, "core.sites.write", { siteId });
  const { links, access, domain: rawDomain, ...fields } = siteInput.parse(input);
  const names = parseDomain(rawDomain);
  const workspaceId = user.workspace.id;
  const internal = can(user, "core.sites.internal", { siteId });
  // The client and the team decide who can see a site, so limited roles can't change them.
  const managesClient = canEverywhere(user, "core.sites.write");
  const managesAccess = internal && managesClient;
  try {
    await db.transaction(async (tx) => {
      const before = await findSite(tx, user, siteId);
      const data: Partial<typeof sites.$inferInsert> = { ...fields, ...names };
      if (!internal) {
        delete data.notes;
        delete data.externalId;
      }
      if (managesClient) {
        await assertReferences(tx, workspaceId, fields.clientId, managesAccess ? access.map((a) => a.userId) : []);
      } else {
        delete data.clientId;
      }

      const changes: Record<string, unknown> = diff(before, data);
      await tx.update(sites).set(data).where(eq(sites.id, siteId));
      if (internal) {
        const old = await tx.select().from(siteLinks).where(eq(siteLinks.siteId, siteId)).orderBy(asc(siteLinks.position));
        const from = old.map(({ type, label, url, color }) => ({ type, label, url, color }));
        const to = links.map(({ type, label, url, color }) => ({ type, label, url, color }));
        Object.assign(changes, diff({ links: from }, { links: to }));
        await replaceLinks(tx, workspaceId, siteId, links);
      }
      if (managesAccess) {
        Object.assign(changes, await changeAccess(tx, workspaceId, siteId, access));
      }
      await logUserAction(tx, user, {
        action: "site.update",
        target: { type: "site", id: siteId, name: names.domain },
        data: changes,
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicate(names.domain);
    throw err;
  }
}

/** Returns what changed, for the activity log. */
async function changeAccess(tx: Tx, workspaceId: string, siteId: string, access: Access[]) {
  const sorted = (list: Access[]) => list.map(({ userId, responsibilities }) => ({ userId, responsibilities: [...responsibilities].sort() })).sort((a, b) => a.userId.localeCompare(b.userId));
  const old = (await tx.select().from(siteAccess).where(eq(siteAccess.siteId, siteId))).map((a) => ({ userId: a.userId, responsibilities: responsibilitiesOf(a) }));
  const changes = diff({ access: sorted(old) }, { access: sorted(access) });
  if (Object.keys(changes).length) await replaceAccess(tx, workspaceId, siteId, access);
  return changes;
}

export async function renameSite(user: CurrentUser, siteId: string, input: string) {
  authorize(user, "core.sites.write", { siteId });
  const name = siteInput.shape.name.parse(input);
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    if (site.name === name) return;
    await tx.update(sites).set({ name }).where(eq(sites.id, siteId));
    await logUserAction(tx, user, { action: "site.update", target: { type: "site", id: siteId, name: site.domain }, data: diff({ name: site.name }, { name }) });
  });
}

/** Who works on a site and what for. The rules and the tickets go by it. */
export async function setSitePeople(user: CurrentUser, siteId: string, input: SiteInput["access"]) {
  authorizeEverywhere(user, "core.sites.write");
  authorize(user, "core.sites.internal", { siteId });
  const access = siteInput.shape.access.parse(input);
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    await assertReferences(tx, site.workspaceId, null, access.map((a) => a.userId));
    const changes = await changeAccess(tx, site.workspaceId, siteId, access);
    if (Object.keys(changes).length) await logUserAction(tx, user, { action: "site.update", target: { type: "site", id: siteId, name: site.domain }, data: changes });
  });
}

export async function setSiteStatus(user: CurrentUser, siteId: string, status: "active" | "paused") {
  authorize(user, "core.sites.write", { siteId });
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    if (site.status === status) return;
    await tx.update(sites).set({ status }).where(eq(sites.id, siteId));
    await logUserAction(tx, user, {
      action: status === "paused" ? "site.pause" : "site.resume",
      target: { type: "site", id: siteId, name: site.domain },
    });
    if (status === "active" && site.stage === "live") await runHooks(tx, site.workspaceId, "siteLive", site, { fresh: false });
  });
}

/** "Go live" starts the alerts, and what the site looks like from now on is what is normal for it. */
export async function setSiteStage(user: CurrentUser, siteId: string, input: Stage) {
  authorize(user, "core.sites.write", { siteId });
  const stage = z.enum(STAGES).parse(input);
  await db.transaction(async (tx) => {
    const site = await findSite(tx, user, siteId);
    if (site.stage === stage) return;
    if (site.archivedAt) throw new UserError("Restore the site first.");
    if (site.status === "paused") throw new UserError("Resume the site first.");
    await tx.update(sites).set({ stage }).where(eq(sites.id, siteId));
    await logUserAction(tx, user, {
      action: stage === "live" ? "site.go_live" : "site.stage",
      target: { type: "site", id: siteId, name: site.domain },
      data: diff({ stage: site.stage }, { stage }),
    });
    if (stage !== "live") return;
    await runHooks(tx, site.workspaceId, "siteLive", site, { fresh: true });
    await beginOnboarding(tx, user, site);
  });
}

/** Soft delete: history stays, and the domain can be added again. */
export async function setSiteArchived(user: CurrentUser, siteId: string, archived: boolean) {
  authorize(user, "core.sites.archive", { siteId });
  const site = await findSite(db, user, siteId);
  if (!archived && (await openDeletion(siteId))) throw new UserError("This site is being deleted, so it can't be restored.");
  try {
    await db.transaction(async (tx) => {
      await tx.update(sites).set({ archivedAt: archived ? new Date() : null }).where(eq(sites.id, siteId));
      await logUserAction(tx, user, {
        action: archived ? "site.archive" : "site.restore",
        target: { type: "site", id: siteId, name: site.domain },
      });
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw duplicate(site.domain);
    throw err;
  }
}

/* ---------- Assignments, from the user page ---------- */

export async function getUserSiteIds(user: CurrentUser, targetUserId: string) {
  authorize(user, "core.users.manage");
  const rows = await db
    .select({ id: siteAccess.siteId })
    .from(siteAccess)
    .where(and(eq(siteAccess.workspaceId, user.workspace.id), eq(siteAccess.userId, targetUserId)));
  return rows.map((r) => r.id);
}

/** Replaces the live sites a user is assigned to. Responsibilities of kept sites stay as they are. */
export async function setUserSites(user: CurrentUser, targetUserId: string, siteIds: string[]) {
  authorize(user, "core.users.manage");
  const ids = [...new Set(z.array(uuid).parse(siteIds))];
  const workspaceId = user.workspace.id;
  await db.transaction(async (tx) => {
    await assertReferences(tx, workspaceId, null, [targetUserId]);
    const live = await tx
      .select({ id: sites.id })
      .from(sites)
      .where(and(eq(sites.workspaceId, workspaceId), isNull(sites.archivedAt)));
    const liveIds = new Set(live.map((s) => s.id));
    if (!ids.every((id) => liveIds.has(id))) throw new UserError("Site not found.");
    const mine = and(eq(siteAccess.workspaceId, workspaceId), eq(siteAccess.userId, targetUserId));
    const current = (await tx.select({ id: siteAccess.siteId }).from(siteAccess).where(mine)).map((r) => r.id);
    // The form lists live sites only, so leave assignments to archived ones alone.
    const removed = current.filter((id) => liveIds.has(id) && !ids.includes(id));
    const added = ids.filter((id) => !current.includes(id));
    if (removed.length) await tx.delete(siteAccess).where(and(mine, inArray(siteAccess.siteId, removed)));
    if (added.length) await tx.insert(siteAccess).values(added.map((siteId) => ({ workspaceId, siteId, userId: targetUserId })));
    if (added.length || removed.length) {
      const [target] = await tx.select({ email: users.email }).from(users).where(eq(users.id, targetUserId));
      await logUserAction(tx, user, {
        action: "user.sites_change",
        target: { type: "user", id: targetUserId, name: target?.email },
        data: { added, removed },
      });
    }
  });
}

/* ---------- Discovery ---------- */

/** `signal`: nobody waits for the answer any more. */
export async function discoverForNewSite(user: CurrentUser, input: string, signal?: AbortSignal) {
  authorizeEverywhere(user, "core.sites.write");
  const { domain } = parseDomain(input);
  const [existing] = await db
    .select({ id: sites.id })
    .from(sites)
    .where(and(eq(sites.workspaceId, user.workspace.id), eq(sites.domain, domain), isNull(sites.archivedAt)));
  if (existing) throw duplicate(domain);
  const discovery = await discoverSite(domain, { get: (url, o) => safeFetch(url, { ...o, signal }) });
  return { domain, name: shortName({ ...discovery, domain }), discovery };
}
