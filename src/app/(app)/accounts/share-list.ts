import "server-only";
import { can, type CurrentUser } from "@/core/permissions/can";
import type { ItemRef } from "@/modules/vault/items";
import { openShares } from "@/modules/vault/shares";
import { formatDate } from "@/ui/format";

/** The same people who may open it. */
export const canShare = (user: CurrentUser, canReveal: boolean) => canReveal && can(user, "vault.share");

export interface ShareView { id: string; made: string; until: string }
/** The links nobody opened yet. */
export const shareList = async (user: CurrentUser, item: ItemRef): Promise<ShareView[]> =>
  (await openShares(user, item)).map((s) => ({ id: s.id, made: formatDate(s.createdAt, user.workspace.timezone), until: formatDate(s.expiresAt, user.workspace.timezone) }));
