import { randomInt } from "node:crypto";
import { and, desc, eq, gt, isNull } from "drizzle-orm";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { loadCurrentUser } from "@/core/auth/context";
import { allowAttempt } from "@/core/auth/rate-limit";
import { hashToken, newToken } from "@/core/auth/tokens";
import { db } from "@/core/db/client";
import { ConfirmError, ForbiddenError, UserError } from "@/core/errors";
import { addToInbox } from "@/core/inbox/service";
import { shareEmail } from "@/core/notifications/email/direct";
import { appUrl } from "@/core/notifications/send";
import { sendDirectEmail } from "@/core/notifications/service";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { decrypt } from "@/core/secrets/crypto";
import { emailConfigured } from "@/core/settings/sending";
import { email, uuid } from "@/core/validation";
import { formatDate } from "@/ui/format";
import { countReveal, logVault } from "./audit";
import { PIN_TRIES, REVEALS_PER_HOUR, SHARE_HOURS } from "./constants";
import { activityTarget, findAccount, findItem, findMailbox, itemRef, mayOpen, place, type ItemRef } from "./items";
import { vaultEvents, vaultShares } from "./schema";
import type { MailSettings } from "./setup-text";

const input = z.object({ hours: z.coerce.number().refine((h) => (SHARE_HOURS as readonly number[]).includes(h), "Choose how long it works"), pin: z.boolean(), /** Whoever gets the link by email. The PIN never goes with it. */ to: z.union([z.literal(""), email]).default("") });

/** The link and the PIN are answered once and can't be found again. The token is behind the #, so no server log has it. */
export async function createShare(user: CurrentUser, ref: ItemRef, options: z.input<typeof input>, { confirmed }: { confirmed: boolean }) {
  authorize(user, "vault.share");
  const item = itemRef.parse(ref);
  const { hours, pin, to } = input.parse(options);
  // An email stays in a mailbox, so the link in it is never enough by itself.
  const withPin = pin || to !== "";
  if (to && !(await emailConfigured(user.workspace.id))) throw new UserError("Email isn't set up yet, so copy the link instead.");
  const made = await db.transaction(async (tx) => {
    const row = await findItem(tx, user, item);
    if (!(await mayOpen(tx, user, "vault.share", item))) throw new ForbiddenError(`You weren't given this ${item.type}. Ask whoever manages the accounts.`);
    if (row.archivedAt) throw new UserError("Restore it first.");
    if (!row.secretEnc) throw new UserError("No password is saved, so there is nothing to share.");
    if (!confirmed) throw new ConfirmError();
    // Whoever has the link sees the password, so it counts like opening it.
    if (!(await countReveal(tx, user, "share_create", { ...item, name: row.name }))) return null;
    const token = newToken();
    const expiresAt = new Date(Date.now() + hours * 3_600_000);
    const pin = withPin ? String(randomInt(0, 1_000_000)).padStart(6, "0") : null;
    await tx.insert(vaultShares).values({ workspaceId: user.workspace.id, itemType: item.type, itemId: item.id, tokenHash: hashToken(token), pinHash: pin && hashToken(`${token}:${pin}`), createdBy: user.id, expiresAt });
    await logUserAction(tx, user, { action: "vault.share", target: activityTarget(item.type, item.id, row.name), data: { hours, pin: withPin, ...(to && { emailedTo: to }) } });
    return { url: `${appUrl("/share")}#${token}`, pin, expiresAt };
  });
  if (!made) throw new UserError(`You opened ${REVEALS_PER_HOUR} passwords in the last hour. Wait a while. The Owners were told.`);
  const { url, pin: code, expiresAt } = made;
  if (!to) return { url, pin: code, sent: null };
  const by = user.name || user.email;
  const until = formatDate(expiresAt, user.workspace.timezone);
  // The link works anyway, so it is shown when the email fails.
  const sent = await sendDirectEmail(user.workspace.id, "share_link", shareEmail({ to, by, workspace: user.workspace.name, until, href: url })).then(() => to, () => false as const);
  return { url, pin: code, sent };
}

/** The links that still work. */
export async function openShares(user: CurrentUser, ref: ItemRef) {
  authorize(user, "vault.share");
  await findItem(db, user, itemRef.parse(ref));
  if (!(await mayOpen(db, user, "vault.share", ref))) return [];
  return db
    .select({ id: vaultShares.id, createdAt: vaultShares.createdAt, expiresAt: vaultShares.expiresAt })
    .from(vaultShares)
    .where(and(eq(vaultShares.workspaceId, user.workspace.id), eq(vaultShares.itemType, ref.type), eq(vaultShares.itemId, ref.id), isNull(vaultShares.openedAt), isNull(vaultShares.revokedAt), gt(vaultShares.expiresAt, new Date())))
    .orderBy(desc(vaultShares.createdAt));
}

export async function revokeShare(user: CurrentUser, shareId: string) {
  authorize(user, "vault.share");
  await db.transaction(async (tx) => {
    const [share] = await tx.select().from(vaultShares).where(and(eq(vaultShares.id, uuid.parse(shareId)), eq(vaultShares.workspaceId, user.workspace.id))).for("update");
    if (!share || share.openedAt || share.revokedAt) throw new UserError("This link doesn't work any more.");
    const item = { type: share.itemType, id: share.itemId };
    const row = await findItem(tx, user, item);
    if (!(await mayOpen(tx, user, "vault.share", item))) throw new ForbiddenError();
    await tx.update(vaultShares).set({ revokedAt: new Date() }).where(eq(vaultShares.id, share.id));
    await logUserAction(tx, user, { action: "vault.share_revoke", target: activityTarget(item.type, item.id, row.name) });
    await logVault(tx, user, "share_revoke", { ...item, name: row.name });
  });
}

const GONE = "This link doesn't work any more. It was opened already, or it is too old. Ask for a new one.";

export interface Shared {
  name: string;
  username: string;
  password: string;
  loginUrl: string | null;
  /** Only for a mailbox. */
  mail: MailSettings | null;
}

/** For anyone who has the link, once. Everything that is wrong gets the same answer, except the PIN. */
export async function openShare(token: string, pin: string, ip: string): Promise<{ shared: Shared } | { pin: "missing" | "wrong" }> {
  if (!(await allowAttempt("token", ip))) throw new UserError("Too many tries. Wait a few minutes.");
  return db.transaction(async (tx) => {
    const [share] = await tx.select().from(vaultShares).where(and(eq(vaultShares.tokenHash, hashToken(token)), isNull(vaultShares.openedAt), isNull(vaultShares.revokedAt), gt(vaultShares.expiresAt, new Date()))).for("update");
    if (!share) throw new UserError(GONE);
    // Who made it could have left since then, or lost the account.
    const maker = await loadCurrentUser(share.createdBy);
    const item = { type: share.itemType, id: share.itemId };
    if (!maker || maker.workspace.id !== share.workspaceId || !(await mayOpen(tx, maker, "vault.share", item))) throw new UserError(GONE);
    if (share.pinHash) {
      if (!pin) return { pin: "missing" as const };
      if (hashToken(`${token}:${pin.replace(/\D/g, "")}`) !== share.pinHash) {
        const pinTries = share.pinTries + 1;
        await tx.update(vaultShares).set({ pinTries, ...(pinTries >= PIN_TRIES && { revokedAt: new Date() }) }).where(eq(vaultShares.id, share.id));
        return { pin: "wrong" as const };
      }
    }
    const row = await findItem(tx, maker, item).catch(() => null);
    if (!row?.secretEnc || row.archivedAt) throw new UserError(GONE);
    const password = decrypt(row.secretEnc, place(item, "secret"));
    const box = item.type === "mailbox" ? await findMailbox(tx, maker, item.id) : null;
    const loginUrl = box ? box.webmailUrl : (await findAccount(tx, maker, item.id)).loginUrl;
    await tx.update(vaultShares).set({ openedAt: new Date() }).where(eq(vaultShares.id, share.id));
    await tx.insert(vaultEvents).values({ workspaceId: share.workspaceId, userId: null, actor: `Someone with the link of ${maker.email}`, action: "share_open", itemType: item.type, itemId: item.id, itemName: row.name, ip });
    await addToInbox(tx, [{
      workspaceId: share.workspaceId, userId: maker.id, permission: "vault.read", siteId: box?.siteId, kind: "vault.shared", category: "vault", severity: "info",
      title: `Your share link for ${row.name} was opened`, body: "It doesn't work any more. If that wasn't who you sent it to, change the password.", href: box ? `/sites/${box.siteId}/accounts#${box.id}` : `/accounts/${item.id}`,
    }]);
    return { shared: { name: row.name, username: row.username, password, loginUrl, mail: box && { address: box.address, username: box.username, incomingType: box.incomingType, incomingHost: box.incomingHost, incomingPort: box.incomingPort, incomingSecurity: box.incomingSecurity, outgoingHost: box.outgoingHost, outgoingPort: box.outgoingPort, outgoingSecurity: box.outgoingSecurity, webmailUrl: box.webmailUrl } } };
  });
}
