import { and, asc, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, type Tx } from "@/core/db/client";
import { sites } from "@/core/sites/schema";
import { inboxItems } from "./schema";
import { tellInbox } from "./signal";

export const SITE_READY = "site_ready";
export const readyTitle = (n: number) => (n === 1 ? "Site data ready" : `Data ready for ${n} sites`);
const NAMED = 3;
export const SOME_FAILED = "Something didn't work on some of them, their pages say what.";

/** Unread "Site data ready" of one person becomes one: "Data ready for 6 sites". */
export async function groupReady(tx: Tx, workspaceId: string, userId: string) {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`ready:${userId}`}))`);
  const items = await tx
    .select({ id: inboxItems.id, siteId: inboxItems.siteId, title: inboxItems.title, body: inboxItems.body, name: sites.name })
    .from(inboxItems)
    .leftJoin(sites, eq(sites.id, inboxItems.siteId))
    .where(and(eq(inboxItems.workspaceId, workspaceId), eq(inboxItems.userId, userId), eq(inboxItems.kind, SITE_READY), isNull(inboxItems.readAt)))
    .orderBy(asc(inboxItems.createdAt), asc(inboxItems.id));
  if (items.length < 2) return false;
  const single = new Map(items.flatMap((i) => (i.siteId ? [[i.siteId, i.name ?? ""] as const] : [])));
  // One that was grouped before, or a whole import, has its number in its title.
  const count = single.size + items.filter((i) => !i.siteId).reduce((n, i) => n + Number(i.title.match(/\d+/)?.[0] ?? i.body.match(/^\d+/)?.[0] ?? 1), 0);
  const names = [...single.values()].filter(Boolean).slice(-NAMED);
  const failed = items.some((i) => i.body.includes("Not everything worked") || i.body.includes("Something didn't work"));
  const body = [names.length ? `${names.join(", ")}${count > names.length ? ` and ${count - names.length} more` : ""}.` : "", failed ? SOME_FAILED : ""].filter(Boolean).join(" ");
  const last = items.at(-1)!;
  await tx.update(inboxItems).set({ readAt: new Date() }).where(inArray(inboxItems.id, items.slice(0, -1).map((i) => i.id)));
  await tx.update(inboxItems).set({ siteId: null, title: readyTitle(count), body, href: "/sites" }).where(eq(inboxItems.id, last.id));
  await tellInbox(tx, workspaceId, [userId]);
  return true;
}

/** What came before they were grouped. */
export async function groupOldReady() {
  const people = await db.selectDistinct({ workspaceId: inboxItems.workspaceId, userId: inboxItems.userId }).from(inboxItems).where(and(eq(inboxItems.kind, SITE_READY), isNull(inboxItems.readAt)));
  for (const p of people) await db.transaction((tx) => groupReady(tx, p.workspaceId, p.userId));
}
