import { and, asc, desc, eq, ilike, or, type SQL } from "drizzle-orm";
import { db, type Executor } from "@/core/db/client";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { users } from "@/core/users/schema";
import { activityLog } from "./schema";

export interface ActivityEntry {
  workspaceId: string | null;
  actor: { id: string | null; label: string };
  action: string;
  target?: { type: string; id?: string; name?: string };
  ip?: string | null;
  data?: Record<string, unknown>;
}

export async function logActivity(ex: Executor, e: ActivityEntry) {
  await ex.insert(activityLog).values({
    workspaceId: e.workspaceId,
    actorUserId: e.actor.id,
    actorLabel: e.actor.label,
    action: e.action,
    targetType: e.target?.type,
    targetId: e.target?.id,
    targetName: e.target?.name,
    ip: e.ip,
    data: e.data,
  });
}

export const logUserAction = (
  ex: Executor,
  user: CurrentUser,
  entry: Omit<ActivityEntry, "workspaceId" | "actor">,
) => logActivity(ex, { ip: user.ip, ...entry, workspaceId: user.workspace.id, actor: { id: user.id, label: user.email } });

/** Only the keys that changed, as `{ key: { from, to } }`. */
export function diff<T extends Record<string, unknown>>(before: T, after: Partial<T>) {
  const out: Record<string, { from: unknown; to: unknown }> = {};
  for (const key of Object.keys(after)) {
    if (JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null)) {
      out[key] = { from: before[key] ?? null, to: after[key] ?? null };
    }
  }
  return out;
}

const PAGE = 50;

export async function listActivity(
  user: CurrentUser,
  f: { userId?: string; action?: string; target?: string; page?: number },
) {
  authorize(user, "core.activity.read");
  const like = (v: string) => `%${v.replace(/[\\%_]/g, "\\$&")}%`;
  const where: (SQL | undefined)[] = [eq(activityLog.workspaceId, user.workspace.id)];
  if (f.userId) where.push(eq(activityLog.actorUserId, f.userId));
  if (f.action) where.push(ilike(activityLog.action, like(f.action)));
  if (f.target) where.push(or(ilike(activityLog.targetName, like(f.target)), ilike(activityLog.targetType, like(f.target))));
  const page = Math.max(1, f.page ?? 1);
  const rows = await db
    .select()
    .from(activityLog)
    .where(and(...where))
    .orderBy(desc(activityLog.createdAt))
    .limit(PAGE + 1)
    .offset((page - 1) * PAGE);
  return { rows: rows.slice(0, PAGE), hasMore: rows.length > PAGE, page };
}

/** For the user filter: everyone who appears in the log. */
export async function activityActors(user: CurrentUser) {
  authorize(user, "core.activity.read");
  return db
    .selectDistinct({ id: users.id, email: users.email })
    .from(activityLog)
    .innerJoin(users, eq(users.id, activityLog.actorUserId))
    .where(eq(activityLog.workspaceId, user.workspace.id))
    .orderBy(asc(users.email));
}
