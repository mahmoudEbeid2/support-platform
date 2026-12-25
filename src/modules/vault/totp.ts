import { randomUUID } from "node:crypto";
import { and, eq, gt } from "drizzle-orm";
import { createGuardrails, generateSync } from "otplib";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { ConfirmError, ForbiddenError, UserError } from "@/core/errors";
import { emitEvent } from "@/core/events/service";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { decrypt, encrypt } from "@/core/secrets/crypto";
import { optionalUuid } from "@/core/validation";
import { countReveal, logVault } from "./audit";
import { CODES_SECONDS, REVEALS_PER_HOUR, TOTP_ALGORITHMS } from "./constants";
import { activityTarget, findAccount, mayOpen } from "./items";
import { cleanSecret, isSecret } from "./otpauth";
import { vaultEvents, vaultTotp } from "./schema";
import { writeAccount } from "./service";

const place = (id: string, field: "secret" | "backup_codes") => ({ table: "vault_totp", column: `${field}_enc`, id });

/** Many companies still give keys of 10 bytes. That is theirs to decide, the library would refuse them. */
const guardrails = createGuardrails({ MIN_SECRET_BYTES: 5, MAX_SECRET_BYTES: 512, MIN_PERIOD: 10, MAX_PERIOD: 300 });

export const codeAt = (t: { secret: string; algorithm: (typeof TOTP_ALGORITHMS)[number]; digits: number; period: number }, now: number) =>
  generateSync({ secret: t.secret, algorithm: t.algorithm, digits: t.digits as 6 | 7 | 8, period: t.period, epoch: Math.floor(now / 1000), guardrails });

const entry = z.object({
  issuer: z.string().trim().max(120).default(""),
  label: z.string().trim().max(320).default(""),
  secret: z.string().max(1000).transform(cleanSecret).refine(isSecret, "That isn't a setup key."),
  algorithm: z.enum(TOTP_ALGORITHMS).default("sha1"),
  digits: z.coerce.number().int().min(6).max(8).default(6),
  period: z.coerce.number().int().min(10).max(300).default(30),
});
export type TotpInput = z.input<typeof entry>;

/** What the page of an account shows about it. Nothing secret. */
export async function getTotp(user: CurrentUser, accountId: string) {
  authorize(user, "vault.read");
  await findAccount(db, user, accountId);
  const [t] = await db.select().from(vaultTotp).where(eq(vaultTotp.accountId, accountId));
  return t ? { issuer: t.issuer, label: t.label, period: t.period, hasBackupCodes: !!t.backupCodesEnc, notifyOwnerOnView: t.notifyOwnerOnView, since: t.createdAt } : null;
}
export type TotpView = NonNullable<Awaited<ReturnType<typeof getTotp>>>;

async function put(tx: Tx, user: CurrentUser, accountId: string, input: z.output<typeof entry>, replace: boolean) {
  const account = await findAccount(tx, user, accountId);
  if (account.archivedAt) throw new UserError("Restore the account first.");
  const [old] = await tx.select({ id: vaultTotp.id }).from(vaultTotp).where(eq(vaultTotp.accountId, accountId)).for("update");
  if (old && !replace) throw new UserError(`${account.name} has 2FA here already.`);
  const { secret, ...rest } = input;
  const id = old?.id ?? randomUUID();
  const values = { ...rest, secretEnc: encrypt(secret, place(id, "secret")) };
  if (old) await tx.update(vaultTotp).set(values).where(eq(vaultTotp.id, id));
  else if (!(await tx.insert(vaultTotp).values({ id, workspaceId: user.workspace.id, accountId, ...values }).onConflictDoNothing().returning({ id: vaultTotp.id })).length) throw new UserError(`${account.name} has 2FA here already.`);
  await logUserAction(tx, user, { action: "vault.totp", target: activityTarget("account", accountId, account.name), data: { change: old ? "replaced" : "added" } });
  await logVault(tx, user, "totp_edit", { type: "account", id: accountId, name: account.name });
}

/** `replace`: they were asked. The backup codes belong to the account and stay. */
export async function saveTotp(user: CurrentUser, accountId: string, input: TotpInput, { replace = false } = {}) {
  authorize(user, "vault.manage");
  const parsed = entry.parse(input);
  await db.transaction((tx) => put(tx, user, accountId, parsed, replace));
}

const importInput = z.array(z.object({ entry, /** Null: a new account. */ accountId: optionalUuid })).min(1, "Choose at least one").max(200);

/** From an authenticator app: all of them or none. */
export async function importTotp(user: CurrentUser, list: z.input<typeof importInput>) {
  authorize(user, "vault.manage");
  const rows = importInput.parse(list);
  const ids = rows.flatMap((r) => r.accountId ?? []);
  if (new Set(ids).size !== ids.length) throw new UserError("Two codes are for the same account. Choose another account for one of them.");
  await db.transaction(async (tx) => {
    for (const { entry: e, accountId } of rows) {
      const id = accountId ?? (await writeAccount(tx, user, null, { kind: "other", name: e.issuer || e.label || "2FA account", provider: e.issuer, loginUrl: null, username: e.label, ownerId: null }));
      await put(tx, user, id, e, false);
    }
  });
  return rows.length;
}

const settings = z.object({ notifyOwnerOnView: z.boolean(), /** Undefined: they stay. Empty: they are removed. */ backupCodes: z.string().max(5000).optional() });
export async function saveTotpSettings(user: CurrentUser, accountId: string, input: z.input<typeof settings>) {
  authorize(user, "vault.manage");
  const { notifyOwnerOnView, backupCodes } = settings.parse(input);
  await db.transaction(async (tx) => {
    const account = await findAccount(tx, user, accountId);
    const [t] = await tx.select().from(vaultTotp).where(eq(vaultTotp.accountId, accountId)).for("update");
    if (!t) throw new UserError("This account has no 2FA here.");
    await tx.update(vaultTotp).set({ notifyOwnerOnView, ...(backupCodes !== undefined && { backupCodesEnc: backupCodes.trim() ? encrypt(backupCodes.trim(), place(t.id, "backup_codes")) : null }) }).where(eq(vaultTotp.id, t.id));
    await logUserAction(tx, user, { action: "vault.totp", target: activityTarget("account", accountId, account.name), data: { change: "settings", ...(notifyOwnerOnView !== t.notifyOwnerOnView && { tellOwners: notifyOwnerOnView }), ...(backupCodes !== undefined && { backupCodes: "changed" }) } });
    await logVault(tx, user, "totp_edit", { type: "account", id: accountId, name: account.name });
  });
}

export async function removeTotp(user: CurrentUser, accountId: string) {
  authorize(user, "vault.manage");
  await db.transaction(async (tx) => {
    const account = await findAccount(tx, user, accountId);
    if (!(await tx.delete(vaultTotp).where(eq(vaultTotp.accountId, accountId)).returning({ id: vaultTotp.id })).length) throw new UserError("This account has no 2FA here.");
    await logUserAction(tx, user, { action: "vault.totp", target: activityTarget("account", accountId, account.name), data: { change: "removed" } });
    await logVault(tx, user, "totp_edit", { type: "account", id: accountId, name: account.name });
  });
}

/** Leaves room for a slow answer to the last request of one look. */
const ONE_LOOK = (CODES_SECONDS + 30) * 1000;

/** The code of this moment. The screen asks again when it is over: that is still the same look, for a short while. */
export async function openCode(user: CurrentUser, accountId: string, { confirmed, now = Date.now() }: { confirmed: boolean; now?: number }) {
  const found = await look(user, accountId, "totp", confirmed, now);
  const t = { ...found, secret: decrypt(found.secretEnc, place(found.id, "secret")) };
  const step = t.period * 1000;
  return { code: codeAt(t, now), leftMs: step - (now % step), period: t.period };
}

export async function openBackupCodes(user: CurrentUser, accountId: string, { confirmed }: { confirmed: boolean }) {
  const t = await look(user, accountId, "backup_codes", confirmed, Date.now());
  return decrypt(t.backupCodesEnc!, place(t.id, "backup_codes"));
}

async function look(user: CurrentUser, accountId: string, action: "totp" | "backup_codes", confirmed: boolean, now: number) {
  authorize(user, "vault.totp");
  const row = await db.transaction(async (tx) => {
    const account = await findAccount(tx, user, accountId);
    const item = { type: "account" as const, id: accountId };
    if (!(await mayOpen(tx, user, "vault.totp", item))) throw new ForbiddenError("You weren't given this account. Ask whoever manages the accounts.");
    if (!user.twoFactor.on) throw new UserError("Set up 2FA for your own account first.");
    const [t] = await tx.select().from(vaultTotp).where(eq(vaultTotp.accountId, accountId));
    if (!t) throw new UserError("This account has no 2FA here.");
    if (action === "backup_codes" && !t.backupCodesEnc) throw new UserError("No backup codes are saved.");
    if (action === "totp") {
      const [open] = await tx.select({ id: vaultEvents.id }).from(vaultEvents).where(and(eq(vaultEvents.userId, user.id), eq(vaultEvents.itemId, accountId), eq(vaultEvents.action, "totp"), gt(vaultEvents.createdAt, new Date(now - ONE_LOOK)))).limit(1);
      if (open) return t;
    }
    if (!confirmed) throw new ConfirmError();
    if (!(await countReveal(tx, user, action, { ...item, name: account.name }))) return null;
    if (t.notifyOwnerOnView) {
      await emitEvent(tx, {
        workspaceId: user.workspace.id, module: "vault", type: "vault.totp_viewed", dedupeKey: `vault.totp_viewed:${randomUUID()}`, except: user.id,
        payload: { accountId, account: account.name, who: user.name || user.email, backup: action === "backup_codes" },
      });
    }
    return t;
  });
  // Outside: what was written down about it has to stay.
  if (!row) throw new UserError(`You opened ${REVEALS_PER_HOUR} passwords or codes in the last hour. Wait a while. The Owners were told.`);
  return row;
}
