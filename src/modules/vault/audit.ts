import { and, count, desc, eq, gt, inArray, max, sql } from "drizzle-orm";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ForbiddenError } from "@/core/errors";
import { emitEvent } from "@/core/events/service";
import { can, type CurrentUser } from "@/core/permissions/can";
import { REVEALS_PER_HOUR, type VaultAction } from "./constants";
import { siteMailboxes, vaultAccounts, vaultEvents } from "./schema";

export interface Item {
  type: "account" | "mailbox";
  id: string;
  name: string;
}

export const logVault = (ex: Executor, user: CurrentUser, action: VaultAction, item: Item, detail?: string) =>
  ex.insert(vaultEvents).values({ workspaceId: user.workspace.id, userId: user.id, actor: user.email, action, itemType: item.type, itemId: item.id, itemName: item.name, detail, ip: user.ip });

const HOUR = 3_600_000;

/** Writes down that a password or code was opened. False: too many this hour, so it must stay closed. The Owners hear about that once an hour. */
export async function countReveal(tx: Tx, user: CurrentUser, action: "reveal" | "totp" | "backup_codes" | "share_create", item: Item, now = new Date()) {
  // Ten at the same time are ten, not one.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`vault:${user.id}`}))`);
  const [seen] = await tx.select({ n: count() }).from(vaultEvents).where(and(eq(vaultEvents.userId, user.id), inArray(vaultEvents.action, ["reveal", "totp", "backup_codes", "share_create"]), gt(vaultEvents.createdAt, new Date(now.getTime() - HOUR))));
  if (seen!.n >= REVEALS_PER_HOUR) {
    await emitEvent(tx, {
      workspaceId: user.workspace.id, module: "vault", type: "vault.limit", dedupeKey: `vault.limit:${user.id}:${Math.floor(now.getTime() / HOUR)}`,
      payload: { who: user.name || user.email },
    });
    return false;
  }
  await logVault(tx, user, action, item);
  return true;
}

/** What one person opened, for when they leave, or who opened one account. */
export async function listVaultEvents(user: CurrentUser, f: { userId?: string; itemId?: string; limit?: number }) {
  if (!can(user, "vault.manage")) throw new ForbiddenError();
  return db
    .select({ id: vaultEvents.id, at: vaultEvents.createdAt, actor: vaultEvents.actor, action: vaultEvents.action, itemType: vaultEvents.itemType, itemId: vaultEvents.itemId, itemName: vaultEvents.itemName, detail: vaultEvents.detail, ip: vaultEvents.ip, siteId: siteMailboxes.siteId })
    .from(vaultEvents)
    .leftJoin(siteMailboxes, eq(siteMailboxes.id, vaultEvents.itemId))
    .where(and(eq(vaultEvents.workspaceId, user.workspace.id), f.userId ? eq(vaultEvents.userId, f.userId) : undefined, f.itemId ? eq(vaultEvents.itemId, f.itemId) : undefined))
    .orderBy(desc(vaultEvents.createdAt))
    .limit(f.limit ?? 500);
}

/** Every account a person looked into, and whether they would still get in with what they saw. */
export async function openedBy(user: CurrentUser, userId: string) {
  if (!can(user, "vault.manage")) throw new ForbiddenError();
  const rows = await db
    .select({ id: vaultEvents.itemId, type: vaultEvents.itemType, name: sql<string>`(array_agg(${vaultEvents.itemName} order by ${vaultEvents.createdAt} desc))[1]`, last: max(vaultEvents.createdAt), siteId: siteMailboxes.siteId,
      changedAt: sql<Date | null>`coalesce(${vaultAccounts.passwordChangedAt}, ${siteMailboxes.passwordChangedAt})`.mapWith(vaultAccounts.passwordChangedAt),
      hasPassword: sql<boolean>`coalesce(${vaultAccounts.secretEnc}, ${siteMailboxes.secretEnc}) is not null`,
    })
    .from(vaultEvents)
    .leftJoin(vaultAccounts, eq(vaultAccounts.id, vaultEvents.itemId))
    .leftJoin(siteMailboxes, eq(siteMailboxes.id, vaultEvents.itemId))
    .where(and(eq(vaultEvents.workspaceId, user.workspace.id), eq(vaultEvents.userId, userId), inArray(vaultEvents.action, ["reveal", "copy", "totp", "backup_codes", "share_create"])))
    .groupBy(vaultEvents.itemId, vaultEvents.itemType, vaultAccounts.id, siteMailboxes.id)
    .orderBy(desc(max(vaultEvents.createdAt)));
  return rows.map(({ changedAt, hasPassword, ...r }) => ({ ...r, last: r.last!, sameSince: hasPassword && (!changedAt || changedAt <= r.last!) }));
}
