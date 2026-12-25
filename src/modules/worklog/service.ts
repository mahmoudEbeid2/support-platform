import { and, desc, eq, gte, isNull, lte, sql } from "drizzle-orm";
import { z } from "zod";
import { diff, logActivity, logUserAction } from "@/core/activity/service";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ForbiddenError, UserError } from "@/core/errors";
import type { WorkDone } from "@/core/modules/types";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { siteScope } from "@/core/permissions/scope";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { emptyToNull, httpUrl, localDay } from "@/core/validation";
import { workspaces } from "@/core/workspaces/schema";
import { REMINDED, WORK_TYPES, type RemindedType, type WorkType } from "./constants";
import { reminderMonths, syncReminders } from "./reminders";
import { workLogEntries, workLogSiteSettings } from "./schema";
import { monthsBetween } from "./words";

/* ---------- Reading ---------- */

type Entry = typeof workLogEntries.$inferSelect;
const mayEdit = (user: CurrentUser, e: Pick<Entry, "siteId" | "authorId">) =>
  can(user, "worklog.manage", { siteId: e.siteId }) || (e.authorId === user.id && can(user, "worklog.write", { siteId: e.siteId }));

/** The newest entry of each type on each of these sites. */
async function lastOfEach(ex: Executor, workspaceId: string, siteId?: string) {
  return ex
    .selectDistinctOn([workLogEntries.siteId, workLogEntries.type], { siteId: workLogEntries.siteId, type: workLogEntries.type, title: workLogEntries.title, doneAt: workLogEntries.doneAt })
    .from(workLogEntries)
    .where(and(eq(workLogEntries.workspaceId, workspaceId), siteId ? eq(workLogEntries.siteId, siteId) : undefined))
    .orderBy(workLogEntries.siteId, workLogEntries.type, desc(workLogEntries.doneAt), desc(workLogEntries.createdAt));
}

/** For the cards: the last work of each kind, and which of it is older than its reminder. */
export async function getWorkSummary(user: CurrentUser, siteId: string, now = new Date()) {
  authorize(user, "worklog.read", { siteId });
  const [last, months] = await Promise.all([lastOfEach(db, user.workspace.id, siteId), reminderMonths(db, user.workspace.id, siteId)]);
  const today = localDay(now, user.workspace.timezone);
  const old = (type: WorkType, doneAt: string) => {
    const limit = (REMINDED as readonly string[]).includes(type) ? months[type as RemindedType] : 0;
    return limit > 0 && monthsBetween(doneAt, today) >= limit;
  };
  return { today, last: last.map(({ type, title, doneAt }) => ({ type, title, doneAt, old: old(type, doneAt) })) };
}

/** When each site was last worked on, for the table. */
export async function lastWorkBySite(user: CurrentUser): Promise<Record<string, string>> {
  if (!can(user, "worklog.read")) return {};
  const rows = await db
    .select({ siteId: workLogEntries.siteId, last: sql<string>`max(${workLogEntries.doneAt})::text` })
    .from(workLogEntries)
    .innerJoin(sites, eq(sites.id, workLogEntries.siteId))
    .where(siteScope(user))
    .groupBy(workLogEntries.siteId);
  return Object.fromEntries(rows.map((r) => [r.siteId, r.last]));
}

const view = (user: CurrentUser, { entry, name, email }: { entry: Entry; name: string | null; email: string | null }) => ({
  id: entry.id, siteId: entry.siteId, type: entry.type, title: entry.title, description: entry.description, doneAt: entry.doneAt, durationMinutes: entry.durationMinutes, links: entry.links,
  ticketNumber: entry.ticketNumber, author: name || email, detected: entry.source === "detected", canEdit: mayEdit(user, entry),
});
export type WorkEntry = ReturnType<typeof view>;

const read = (user: CurrentUser, where: ReturnType<typeof and>, limit: number) =>
  db.select({ entry: workLogEntries, name: users.name, email: users.email }).from(workLogEntries).leftJoin(users, eq(users.id, workLogEntries.authorId))
    .where(and(eq(workLogEntries.workspaceId, user.workspace.id), where)).orderBy(desc(workLogEntries.doneAt), desc(workLogEntries.createdAt)).limit(limit)
    .then((rows) => rows.map((r) => view(user, r)));

export async function listWork(user: CurrentUser, siteId: string, o: { type?: WorkType; from?: string; to?: string; limit?: number } = {}) {
  authorize(user, "worklog.read", { siteId });
  return read(user, and(eq(workLogEntries.siteId, siteId), o.type && eq(workLogEntries.type, o.type), o.from ? gte(workLogEntries.doneAt, o.from) : undefined, o.to ? lte(workLogEntries.doneAt, o.to) : undefined), o.limit ?? 5000);
}

/** The entry a ticket left. Null when there is none, or for people who don't see it. */
export async function workOfTicket(user: CurrentUser, ticketId: string) {
  const [entry] = await read(user, eq(workLogEntries.ticketId, ticketId), 1);
  return entry && can(user, "worklog.read", { siteId: entry.siteId }) ? entry : null;
}

/* ---------- Writing ---------- */

export const workInput = z.object({
  type: z.enum(WORK_TYPES),
  title: z.string().trim().min(1, "Enter a title").max(200),
  description: z.string().trim().max(5000).default(""),
  doneAt: z.iso.date("Choose a date"),
  durationMinutes: z.preprocess(emptyToNull, z.coerce.number().int("Use whole minutes").min(1).max(100_000).nullable()).default(null),
  links: z.array(z.object({ label: z.string().trim().max(80).default(""), url: httpUrl })).max(20).default([]),
});
export type WorkInput = z.input<typeof workInput>;

const parse = (user: CurrentUser, input: WorkInput) => {
  const data = workInput.parse(input);
  if (data.doneAt > localDay(new Date(), user.workspace.timezone)) throw new UserError("The date can't be in the future.");
  return data;
};
const target = (e: Pick<Entry, "id" | "title">) => ({ type: "worklog", id: e.id, name: e.title });

export async function logWork(user: CurrentUser, siteId: string, input: WorkInput) {
  authorize(user, "worklog.write", { siteId });
  const data = parse(user, input);
  await db.transaction(async (tx) => {
    const [site] = await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
    if (!site) throw new UserError("Site not found.");
    const [entry] = await tx.insert(workLogEntries).values({ ...data, workspaceId: user.workspace.id, siteId, authorId: user.id }).returning();
    await logUserAction(tx, user, { action: "worklog.create", target: target(entry!), data: { siteId, type: data.type } });
    await syncReminders(tx, user.workspace.id, siteId);
  });
}

async function findEntry(tx: Tx, user: CurrentUser, id: string) {
  const [entry] = await tx.select().from(workLogEntries).where(and(eq(workLogEntries.id, id), eq(workLogEntries.workspaceId, user.workspace.id))).for("update");
  if (!entry || !can(user, "worklog.read", { siteId: entry.siteId })) throw new UserError("Entry not found.");
  if (!mayEdit(user, entry)) throw new ForbiddenError("Only the person who logged it can change it.");
  return entry;
}

export async function updateWork(user: CurrentUser, id: string, input: WorkInput) {
  const data = parse(user, input);
  await db.transaction(async (tx) => {
    const before = await findEntry(tx, user, id);
    await tx.update(workLogEntries).set(data).where(eq(workLogEntries.id, id));
    await logUserAction(tx, user, { action: "worklog.update", target: target(before), data: { siteId: before.siteId, ...diff(before, data) } });
    await syncReminders(tx, user.workspace.id, before.siteId);
  });
}

export async function deleteWork(user: CurrentUser, id: string) {
  await db.transaction(async (tx) => {
    const entry = await findEntry(tx, user, id);
    await tx.delete(workLogEntries).where(eq(workLogEntries.id, id));
    const { type, doneAt } = entry;
    await logUserAction(tx, user, { action: "worklog.delete", target: target(entry), data: { siteId: entry.siteId, type, doneAt } });
    await syncReminders(tx, user.workspace.id, entry.siteId);
  });
}

/** Work that another module saw. A ticket that was reopened and done again keeps its entry, with the new date. */
export async function recordWork(tx: Tx, w: WorkDone) {
  const [workspace] = await tx.select({ timezone: workspaces.timezone }).from(workspaces).where(eq(workspaces.id, w.workspaceId));
  const doneAt = localDay(w.at, workspace!.timezone);
  const [saved] = await tx
    .insert(workLogEntries)
    .values({ workspaceId: w.workspaceId, siteId: w.siteId, type: w.type, title: w.title.slice(0, 200), description: w.description, source: w.source, doneAt, authorId: w.authorId, ticketId: w.ticketId, ticketNumber: w.ticketNumber, links: w.links })
    .onConflictDoUpdate({ target: [workLogEntries.workspaceId, workLogEntries.ticketId], set: { doneAt, updatedAt: new Date() } })
    .returning({ id: workLogEntries.id, title: workLogEntries.title, isNew: sql<boolean>`xmax = 0` });
  if (saved!.isNew) {
    const [author] = w.authorId ? await tx.select({ email: users.email }).from(users).where(eq(users.id, w.authorId)) : [];
    await logActivity(tx, { workspaceId: w.workspaceId, actor: { id: w.authorId, label: author?.email ?? "System" }, action: "worklog.create", target: target(saved!), data: { siteId: w.siteId, type: w.type, ...(w.ticketNumber && { ticket: `#${w.ticketNumber}` }) } });
  }
  await syncReminders(tx, w.workspaceId, w.siteId);
}

/* ---------- Reminders of one site ---------- */

const own = z.preprocess(emptyToNull, z.coerce.number().int().min(0).max(36).nullable());
export const siteRemindersInput = z.object({ designMonths: own, technicalMonths: own });

export async function getSiteReminders(user: CurrentUser, siteId: string) {
  authorize(user, "worklog.manage", { siteId });
  const [row] = await db.select().from(workLogSiteSettings).where(eq(workLogSiteSettings.siteId, siteId));
  return { designMonths: row?.designMonths ?? null, technicalMonths: row?.technicalMonths ?? null };
}

export async function saveSiteReminders(user: CurrentUser, siteId: string, input: z.input<typeof siteRemindersInput>) {
  authorize(user, "worklog.manage", { siteId });
  const data = siteRemindersInput.parse(input);
  const workspaceId = user.workspace.id;
  await db.transaction(async (tx) => {
    const [site] = await tx.select({ domain: sites.domain }).from(sites).where(and(eq(sites.id, siteId), siteScope(user)));
    if (!site) throw new UserError("Site not found.");
    const [before] = await tx.select().from(workLogSiteSettings).where(eq(workLogSiteSettings.siteId, siteId));
    await tx.insert(workLogSiteSettings).values({ siteId, workspaceId, ...data }).onConflictDoUpdate({ target: workLogSiteSettings.siteId, set: { ...data, updatedAt: new Date() } });
    await logUserAction(tx, user, { action: "worklog.reminders", target: { type: "site", id: siteId, name: site.domain }, data: diff({ designMonths: before?.designMonths ?? null, technicalMonths: before?.technicalMonths ?? null }, data) });
    await syncReminders(tx, workspaceId, siteId);
  });
}

/** Once a day, and after the default of the workspace changed. */
export async function syncAllReminders(workspaceId: string) {
  const live = await db.select({ id: sites.id }).from(sites).where(and(eq(sites.workspaceId, workspaceId), eq(sites.status, "active"), eq(sites.stage, "live"), isNull(sites.archivedAt)));
  for (const { id } of live) await db.transaction((tx) => syncReminders(tx, workspaceId, id));
  return { processed: live.length, errors: [] };
}
