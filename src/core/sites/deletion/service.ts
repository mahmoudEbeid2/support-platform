import { and, desc, eq, notInArray, or } from "drizzle-orm";
import { confirmPassword } from "@/core/auth/confirm";
import { db } from "@/core/db/client";
import { isUniqueViolation } from "@/core/db/errors";
import { ForbiddenError, UserError } from "@/core/errors";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { siteDeletions, sites } from "../schema";
import { rowsOf, siteData } from "./data";

const allow = (user: CurrentUser, siteId?: string) => {
  authorize(user, "core.sites.delete", siteId ? { siteId } : undefined);
  if (!user.isOwner) throw new ForbiddenError("Only an Owner can delete a site for good.");
};

async function archivedSite(user: CurrentUser, siteId: string) {
  allow(user, siteId);
  const [site] = await db.select().from(sites).where(and(eq(sites.id, siteId), eq(sites.workspaceId, user.workspace.id)));
  if (!site) throw new UserError("Site not found.");
  if (!site.archivedAt) throw new UserError("Archive the site first. Only an archived site can be deleted.");
  return site;
}

/** What would go and what stays, for the dialog. */
export async function previewDeletion(user: CurrentUser, siteId: string) {
  const site = await archivedSite(user, siteId);
  const counts: Record<string, number> = {};
  let other = 0;
  // A row that two lines find is counted once.
  const lines: ReturnType<typeof rowsOf> = [];
  for (const r of rowsOf(site)) {
    const same = lines.find((l) => l.table === r.table && l.what === r.what);
    if (same) same.where = or(same.where, r.where)!;
    else lines.push(r);
  }
  const found = await Promise.all(lines.map(async (r) => ({ what: r.what, n: await db.$count(r.table, r.where) })));
  for (const { what, n } of found) {
    if (what) counts[what] = (counts[what] ?? 0) + n;
    else other += n;
  }
  const stays = (await Promise.all(siteData().map((d) => d.stays?.(db, site) ?? []))).flat().filter((s) => s.count > 0);
  return { counts, other, stays };
}
export type DeletionPreview = Awaited<ReturnType<typeof previewDeletion>>;

const stamp = (at: Date) => at.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");

/** Nothing goes yet: the worker stops the jobs and waits for the backup. */
export async function requestDeletion(user: CurrentUser, siteId: string, input: { domain: string; password: string }) {
  const site = await archivedSite(user, siteId);
  if (input.domain.trim().toLowerCase() !== site.domain) throw new UserError(`Type ${site.domain} to confirm.`);
  await confirmPassword(user, input.password);
  try {
    const [row] = await db
      .insert(siteDeletions)
      .values({ workspaceId: site.workspaceId, siteId, domain: site.domain, requestedBy: user.id, ip: user.ip, fileName: `deleted-${site.domain.replace(/[^a-z0-9.-]/g, "-").slice(0, 120)}-${stamp(new Date())}` })
      .returning({ id: siteDeletions.id });
    return row!.id;
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError("This site is being deleted already.");
    throw err;
  }
}

/** For its own page, also after the site is gone. */
export async function getDeletion(user: CurrentUser, id: string) {
  allow(user);
  const [row] = await db.select().from(siteDeletions).where(and(eq(siteDeletions.id, id), eq(siteDeletions.workspaceId, user.workspace.id)));
  if (!row) throw new UserError("Not found.");
  return row;
}

export const openDeletion = async (siteId: string) =>
  (await db.select({ id: siteDeletions.id }).from(siteDeletions).where(and(eq(siteDeletions.siteId, siteId), notInArray(siteDeletions.status, ["done", "failed"]))).orderBy(desc(siteDeletions.createdAt)).limit(1))[0]?.id ?? null;
