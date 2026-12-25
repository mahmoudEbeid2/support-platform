import { randomUUID } from "node:crypto";
import { and, count, eq, sql } from "drizzle-orm";
import { generateVAPIDKeys } from "web-push";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { db, type Executor, type Tx } from "@/core/db/client";
import { ConfirmError, ForbiddenError, UserError } from "@/core/errors";
import { appUrl } from "@/core/notifications/send";
import type { CurrentUser } from "@/core/permissions/can";
import { decrypt, encrypt, vaultProblem } from "@/core/secrets/crypto";
import { workspaceSecrets } from "@/core/secrets/schema";
import type { Confirmed, SecretView, Source } from "@/core/settings/sending";
import { workspaces, workspaceSettings } from "@/core/workspaces/schema";
import { pushSubscriptions } from "./schema";

/**
 * The two keys (VAPID) that prove to Google, Apple and Mozilla that a push message
 * is ours. The private one is kept like the email passwords: written, used, never shown.
 */

export interface PushKeys { publicKey: string; privateKey: string; subject: string }

const NAMESPACE = "push";
const SECRET = "vapid_private_key";
const stored = z.object({ publicKey: z.string().catch(""), subject: z.string().catch("") });
const placeOf = (id: string) => ({ table: "workspace_secrets", column: "value_enc", id });

/** They want to know who to write to. On https the address of the app is enough. */
const ownAddress = () => {
  const url = appUrl("/");
  return url.startsWith("https://") ? new URL(url).origin : "";
};

async function read(ex: Executor, workspaceId: string) {
  const [settings] = await ex.select({ data: workspaceSettings.data }).from(workspaceSettings).where(and(eq(workspaceSettings.workspaceId, workspaceId), eq(workspaceSettings.namespace, NAMESPACE)));
  const [secret] = await ex.select().from(workspaceSecrets).where(and(eq(workspaceSecrets.workspaceId, workspaceId), eq(workspaceSecrets.name, SECRET)));
  const own = stored.parse(settings?.data ?? {});
  const env = { publicKey: process.env.VAPID_PUBLIC_KEY?.trim() ?? "", privateKey: process.env.VAPID_PRIVATE_KEY?.trim() ?? "", subject: process.env.VAPID_SUBJECT?.trim() ?? "" };
  const envReady = Boolean(env.publicKey && env.privateKey);
  // The two belong together, so they never come from different places.
  const source: Source = secret ? "dashboard" : envReady ? "env" : null;
  let privateKey = "", broken = false;
  if (secret) {
    try {
      privateKey = decrypt(secret.valueEnc, placeOf(secret.id));
    } catch {
      broken = true;
    }
  } else if (envReady) privateKey = env.privateKey;
  return { own, env, source, broken, secret, privateKey, publicKey: secret ? own.publicKey : envReady ? env.publicKey : "", subject: own.subject || env.subject || ownAddress() };
}

/** Null: push isn't set up. */
export async function pushKeys(workspaceId: string, ex: Executor = db): Promise<PushKeys | null> {
  const { publicKey, privateKey, subject } = await read(ex, workspaceId);
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

const ownerOnly = (user: CurrentUser) => {
  if (!user.isOwner) throw new ForbiddenError("Only an Owner can change how push notifications are sent.");
};

/** For the settings page. The private key is only a word there. */
export async function pushSettings(user: CurrentUser) {
  ownerOnly(user);
  const [r, [devices]] = await Promise.all([read(db, user.workspace.id), db.select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.workspaceId, user.workspace.id))]);
  const secret: SecretView = { source: r.source, changedAt: r.secret?.updatedAt ?? null, broken: r.broken };
  return { secret, publicKey: r.publicKey, subject: r.own.subject, subjectInUse: r.subject, ready: Boolean(r.publicKey && r.privateKey && r.subject), locked: vaultProblem(), devices: devices!.n };
}

/** An email address or an https address. */
const subjectInput = z.string().trim().max(200)
  .transform((s) => (/^[^\s@:/]+@[^\s@]+$/.test(s) ? `mailto:${s}` : s))
  .refine((s) => s === "" || (/^mailto:/.test(s) ? z.email().safeParse(s.slice(7)).success : /^https:\/\//.test(s) && URL.canParse(s)), "Use an email address, or an address with https://");

async function change(user: CurrentUser, { confirmed }: Confirmed, fn: (tx: Tx, now: Awaited<ReturnType<typeof read>>) => Promise<Record<string, unknown>>) {
  ownerOnly(user);
  if (!confirmed) throw new ConfirmError();
  const workspaceId = user.workspace.id;
  await db.transaction(async (tx) => {
    // One change at a time.
    await tx.select({ id: workspaces.id }).from(workspaces).where(eq(workspaces.id, workspaceId)).for("update");
    const data = await fn(tx, await read(tx, workspaceId));
    if (Object.keys(data).length) await logUserAction(tx, user, { action: "settings.push", target: { type: "settings", id: workspaceId, name: "Push notifications" }, data });
  });
}

const save = (tx: Tx, workspaceId: string, data: Partial<z.infer<typeof stored>>) =>
  tx.insert(workspaceSettings).values({ workspaceId, namespace: NAMESPACE, data })
    .onConflictDoUpdate({ target: [workspaceSettings.workspaceId, workspaceSettings.namespace], set: { data: sql`${workspaceSettings.data} || excluded.data`, updatedAt: new Date() } });

/** Makes a new pair. Devices that were turned on with the old one have to be turned on again. */
export async function generatePushKeys(user: CurrentUser, input: { subject?: string }, by: Confirmed) {
  const given = input.subject === undefined ? undefined : subjectInput.parse(input.subject);
  await change(user, by, async (tx, now) => {
    const subject = given ?? now.own.subject;
    if (!subject && !now.env.subject && !ownAddress()) throw new UserError("Enter a contact address first.");
    const pair = generateVAPIDKeys();
    const id = now.secret?.id ?? randomUUID();
    const valueEnc = encrypt(pair.privateKey, placeOf(id));
    await tx.insert(workspaceSecrets).values({ id, workspaceId: user.workspace.id, name: SECRET, valueEnc, changedBy: user.id })
      .onConflictDoUpdate({ target: workspaceSecrets.id, set: { valueEnc, changedBy: user.id, updatedAt: new Date() } });
    await save(tx, user.workspace.id, { publicKey: pair.publicKey, subject });
    return { pushKeys: now.secret ? "replaced" : "made", ...(subject !== now.own.subject && { pushContact: { from: now.own.subject, to: subject } }) };
  });
}

export async function savePushContact(user: CurrentUser, value: string, by: Confirmed) {
  const subject = subjectInput.parse(value);
  await change(user, by, async (tx, now) => {
    if (subject === now.own.subject) return {};
    await save(tx, user.workspace.id, { subject });
    return { pushContact: { from: now.own.subject, to: subject } };
  });
}

export async function removePushKeys(user: CurrentUser, by: Confirmed) {
  await change(user, by, async (tx, now) => {
    if (!now.secret) return {};
    await tx.delete(workspaceSecrets).where(eq(workspaceSecrets.id, now.secret.id));
    await save(tx, user.workspace.id, { publicKey: "" });
    return { pushKeys: "removed" };
  });
}
