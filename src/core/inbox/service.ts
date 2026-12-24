import { and, desc, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { db, type Tx } from "@/core/db/client";
import { can, type CurrentUser } from "@/core/permissions/can";
import { sites } from "@/core/sites/schema";
import { permissionDefs } from "@/registry";
import { inboxItems } from "./schema";

const SHOWN = 20;

export type NewInboxItem = Omit<typeof inboxItems.$inferInsert, "id" | "createdAt" | "readAt">;
export const addToInbox = async (tx: Tx, items: NewInboxItem[]) => {
  if (items.length) await tx.insert(inboxItems).values(items);
};

/** Only what this person may still open. */
function mine(user: CurrentUser) {
  const allowed = [...permissionDefs.keys()].filter((p) => can(user, p));
  return and(
    eq(inboxItems.workspaceId, user.workspace.id),
    eq(inboxItems.userId, user.id),
    allowed.length ? inArray(inboxItems.permission, allowed) : sql`false`,
    user.siteScope === "all" ? undefined : or(isNull(inboxItems.siteId), user.siteIds.size ? inArray(inboxItems.siteId, [...user.siteIds]) : sql`false`),
  );
}

export async function getInbox(user: CurrentUser) {
  const [items, [count]] = await Promise.all([
    db
      .select({
        id: inboxItems.id, kind: inboxItems.kind, title: inboxItems.title, body: inboxItems.body, href: inboxItems.href,
        readAt: inboxItems.readAt, createdAt: inboxItems.createdAt, site: sites.name,
      })
      .from(inboxItems)
      .leftJoin(sites, eq(sites.id, inboxItems.siteId))
      .where(mine(user))
      // The unread ones first, or an old one could never be found.
      .orderBy(sql`${inboxItems.readAt} is not null`, desc(inboxItems.createdAt))
      .limit(SHOWN),
    db
      .select({ unread: sql<number>`count(*)::int`, subjects: sql<number>`count(distinct ${inboxItems.subjectId})::int` })
      .from(inboxItems)
      .where(and(mine(user), isNull(inboxItems.readAt))),
  ]);
  return {
    unread: count!.unread,
    /** Tickets with something unread. */
    tickets: count!.subjects,
    items: items.map(({ readAt, createdAt, ...i }) => ({ ...i, unread: !readAt, at: createdAt.toISOString() })),
  };
}
export type Inbox = Awaited<ReturnType<typeof getInbox>>;

/** One, everything about one thing, or all of them. */
export async function markRead(user: CurrentUser, what: { id: string } | { subjectId: string } | "all") {
  await db
    .update(inboxItems)
    .set({ readAt: new Date() })
    .where(and(eq(inboxItems.workspaceId, user.workspace.id), eq(inboxItems.userId, user.id), isNull(inboxItems.readAt), what === "all" ? undefined : "id" in what ? eq(inboxItems.id, what.id) : eq(inboxItems.subjectId, what.subjectId)));
}

export async function unreadAbout(user: CurrentUser, subjectId: string) {
  const [row] = await db.select({ n: sql<number>`count(*)::int` }).from(inboxItems).where(and(mine(user), eq(inboxItems.subjectId, subjectId), isNull(inboxItems.readAt)));
  return row!.n;
}

/** What has something unread, for a dot in a list. */
export async function unreadSubjects(user: CurrentUser) {
  const rows = await db.selectDistinct({ id: inboxItems.subjectId }).from(inboxItems).where(and(mine(user), isNull(inboxItems.readAt)));
  return new Set(rows.flatMap((r) => r.id ?? []));
}
