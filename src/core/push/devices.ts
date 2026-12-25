import { createHash, randomUUID } from "node:crypto";
import { and, asc, count, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { loadCurrentUser } from "@/core/auth/context";
import { db, type Executor } from "@/core/db/client";
import { UserError } from "@/core/errors";
import type { CurrentUser } from "@/core/permissions/can";
import { decrypt, encrypt } from "@/core/secrets/crypto";
import { users } from "@/core/users/schema";
import { uuid } from "@/core/validation";
import { deviceName } from "./device-name";
import { pushKeys } from "./keys";
import type { PushPayload } from "./message";
import { pushSubscriptions } from "./schema";
import { PushError, sendWebPush, type PushSend, type PushTarget } from "./send";

const MAX_DEVICES = 15;
const placeOf = (id: string) => ({ table: "push_subscriptions", column: "keys_enc", id });

/** The services of the browsers. We send to this address, so it can't be just anything. */
const SERVICES = /^(?:fcm\.googleapis\.com|(?:[\w-]+\.)*push\.services\.mozilla\.com|(?:[\w-]+\.)*notify\.windows\.com|(?:[\w-]+\.)*push\.apple\.com)$/;
const isService = (url: string) => {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === "https:" && !u.port && !u.username && !u.password && SERVICES.test(u.hostname);
};

const base64url = z.string().max(200).regex(/^[\w-]+=*$/);
export const deviceInput = z.object({
  endpoint: z.string().max(1000).refine(isService, "This browser uses a push service we don't know."),
  keys: z.object({ p256dh: base64url, auth: base64url }),
  /** The address it had before. */
  old: z.string().max(1000).nullish(),
});

/** Tells the browser which one of the list it is, without the address. */
export const markOf = (endpoint: string) => createHash("sha256").update(endpoint).digest("hex").slice(0, 24);

export async function listDevices(user: CurrentUser) {
  const [rows, keys] = await Promise.all([
    db.select().from(pushSubscriptions).where(and(eq(pushSubscriptions.userId, user.id), eq(pushSubscriptions.workspaceId, user.workspace.id))).orderBy(asc(pushSubscriptions.createdAt)),
    pushKeys(user.workspace.id),
  ]);
  return {
    /** Null: an Owner has to set it up first. */
    serverKey: keys?.publicKey ?? null,
    devices: rows.map((d) => ({ id: d.id, name: d.name, mark: markOf(d.endpoint), createdAt: d.createdAt, lastUsedAt: d.lastUsedAt, lastError: d.lastError, outdated: keys !== null && d.serverKey !== keys.publicKey })),
  };
}
export type Device = Awaited<ReturnType<typeof listDevices>>["devices"][number];

/** Turns push on for the browser that asks. The same browser again only gets its new keys. */
export async function addDevice(user: CurrentUser, input: z.input<typeof deviceInput>, browser: { userAgent: string; touch?: boolean }) {
  const { endpoint, keys, old } = deviceInput.parse(input);
  const server = await pushKeys(user.workspace.id);
  if (!server) throw new UserError("Push notifications aren't set up yet. An Owner can do that under Settings › Notifications.");
  await db.transaction(async (tx) => {
    // One at a time, or someone could get past the limit.
    await tx.select({ id: users.id }).from(users).where(eq(users.id, user.id)).for("update");
    const known = await tx.select().from(pushSubscriptions).where(inArray(pushSubscriptions.endpoint, old ? [endpoint, old] : [endpoint]));
    const now = known.find((d) => d.endpoint === endpoint) ?? known.find((d) => d.userId === user.id);
    const mine = now?.userId === user.id && now.workspaceId === user.workspace.id;
    const id = now?.id ?? randomUUID();
    const values = { endpoint, keysEnc: encrypt(JSON.stringify(keys), placeOf(id)), serverKey: server.publicKey, lastError: null };
    if (mine) return void (await tx.update(pushSubscriptions).set(values).where(eq(pushSubscriptions.id, id)));
    const [n] = await tx.select({ n: count() }).from(pushSubscriptions).where(eq(pushSubscriptions.userId, user.id));
    if (n!.n >= MAX_DEVICES) throw new UserError(`That's ${MAX_DEVICES} devices already. Remove one you don't use any more.`);
    const name = deviceName(browser.userAgent, browser.touch);
    const row = { ...values, workspaceId: user.workspace.id, userId: user.id, name, lastUsedAt: null };
    // Someone else used this browser before. From now on it is of whoever turned it on last.
    if (now) await tx.update(pushSubscriptions).set(row).where(eq(pushSubscriptions.id, id));
    else await tx.insert(pushSubscriptions).values({ id, ...row });
    await logUserAction(tx, user, { action: "account.push_on", data: { device: name } });
  });
}

const mine = (user: CurrentUser, id: string) => and(eq(pushSubscriptions.id, uuid.parse(id)), eq(pushSubscriptions.userId, user.id), eq(pushSubscriptions.workspaceId, user.workspace.id));

export async function renameDevice(user: CurrentUser, id: string, text: string) {
  const name = z.string().trim().min(1, "Give it a name.").max(60).parse(text);
  await db.transaction(async (tx) => {
    const [before] = await tx.select({ name: pushSubscriptions.name }).from(pushSubscriptions).where(mine(user, id)).for("update");
    if (!before) throw new UserError("Device not found.");
    if (before.name === name) return;
    await tx.update(pushSubscriptions).set({ name }).where(mine(user, id));
    await logUserAction(tx, user, { action: "account.push_rename", data: { device: { from: before.name, to: name } } });
  });
}

export async function removeDevice(user: CurrentUser, id: string) {
  await db.transaction(async (tx) => {
    const [gone] = await tx.delete(pushSubscriptions).where(mine(user, id)).returning({ name: pushSubscriptions.name });
    if (gone) await logUserAction(tx, user, { action: "account.push_off", data: { device: gone.name } });
  });
}

/* ---------- Sending ---------- */

/** The devices of these people, as addresses for the outbox. None while push isn't set up. */
export async function pushRecipients(ex: Executor, workspaceId: string, userIds: string[]) {
  if (!userIds.length) return [];
  const rows = await ex.select({ id: pushSubscriptions.id }).from(pushSubscriptions).where(and(eq(pushSubscriptions.workspaceId, workspaceId), inArray(pushSubscriptions.userId, userIds)));
  if (!rows.length || !(await pushKeys(workspaceId, ex))) return [];
  return rows.map((r) => ({ channel: "push" as const, recipient: r.id }));
}

/** Names for the log. The address of a device never leaves this file. */
export async function deviceLabels(ids: string[]) {
  const known = ids.filter((id) => uuid.safeParse(id).success);
  const rows = known.length ? await db.select({ id: pushSubscriptions.id, name: pushSubscriptions.name, email: users.email }).from(pushSubscriptions).innerJoin(users, eq(users.id, pushSubscriptions.userId)).where(inArray(pushSubscriptions.id, known)) : [];
  const labels = new Map(rows.map((r) => [r.id, `${r.name} of ${r.email}`]));
  return (id: string) => labels.get(id) ?? "a device that was removed";
}

/** Sends to one device and writes down how it went. `make` gets its owner as they are now, and can say no with null. */
export async function sendToDevice(id: string, make: (user: CurrentUser) => PushPayload | null, send: PushSend = sendWebPush) {
  const [d] = await db.select().from(pushSubscriptions).where(eq(pushSubscriptions.id, id));
  if (!d) throw new PushError("This device was removed.", "gone");
  const user = await loadCurrentUser(d.userId);
  const payload = user?.workspace.id === d.workspaceId ? make(user) : null;
  if (!payload) throw new PushError("Its owner may not see this any more.", "gone");
  const note = (values: Partial<typeof pushSubscriptions.$inferInsert>) => db.update(pushSubscriptions).set(values).where(and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.endpoint, d.endpoint)));
  try {
    const keys = await pushKeys(d.workspaceId);
    if (!keys) throw new PushError("Push notifications aren't set up.", "stop");
    if (keys.publicKey !== d.serverKey) throw new PushError("The keys changed. Turn push on again on this device.", "stop");
    let to: PushTarget["keys"];
    try {
      to = JSON.parse(decrypt(d.keysEnc, placeOf(id)));
    } catch {
      throw new PushError("This device was saved with another VAULT_KEY. Turn push on again there.", "stop");
    }
    await send({ endpoint: d.endpoint, keys: to }, JSON.stringify(payload), { keys, critical: payload.severity === "critical", tag: payload.tag });
    await note({ lastUsedAt: new Date(), lastError: null });
  } catch (err) {
    // Unless it got a new address while we were sending.
    if (err instanceof PushError && err.kind === "gone") await db.delete(pushSubscriptions).where(and(eq(pushSubscriptions.id, id), eq(pushSubscriptions.endpoint, d.endpoint)));
    else await note({ lastError: err instanceof PushError ? err.message : "It could not be sent." });
    throw err;
  }
}
