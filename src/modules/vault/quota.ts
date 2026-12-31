import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { z } from "zod";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { closeEvents, emitEvent } from "@/core/events/service";
import { describeError, safeFetch, type Fetcher } from "@/core/http/safe-fetch";
import type { JobContext, JobResult } from "@/core/modules/types";
import { decrypt } from "@/core/secrets/crypto";
import { sites } from "@/core/sites/schema";
import { FULL } from "./constants";
import { place } from "./items";
import { siteMailboxes, vaultAccounts, vaultAccountSites } from "./schema";

type Box = typeof siteMailboxes.$inferSelect;

/** Below this it was emptied, and the next time it is full is news again. */
const RELIEF = 5;

export const percentUsed = (b: { quotaUsedMb: number | null; quotaLimitMb: number | null }) => (b.quotaUsedMb !== null && b.quotaLimitMb ? Math.round((b.quotaUsedMb / b.quotaLimitMb) * 100) : null);

/** Saves how full a mailbox is, and tells people once when it gets tight. */
export async function noteQuota(tx: Tx, box: Box, quota: { used: number | null; limit: number | null }, source: "manual" | "cpanel" | "imap", now = new Date()) {
  const percent = percentUsed({ quotaUsedMb: quota.used, quotaLimitMb: quota.limit });
  const reached = percent === null ? 0 : percent >= FULL.critical ? FULL.critical : percent >= FULL.warning ? FULL.warning : 0;
  // A little under the line is still the same news.
  const level = reached >= box.quotaLevel || percent === null || percent < box.quotaLevel - RELIEF ? reached : box.quotaLevel;
  await tx.update(siteMailboxes).set({ quotaUsedMb: quota.used, quotaLimitMb: quota.limit, quotaSource: quota.used === null ? null : source, quotaCheckedAt: now, quotaError: null, quotaLevel: level }).where(eq(siteMailboxes.id, box.id));
  const about = { workspaceId: box.workspaceId, module: "vault" };
  if (level !== box.quotaLevel) await closeEvents(tx, { ...about, types: ["vault.mailbox_full"], siteId: box.siteId, payload: { mailboxId: box.id } });
  if (level > box.quotaLevel) {
    await emitEvent(tx, { ...about, siteId: box.siteId, type: "vault.mailbox_full", dedupeKey: `vault.mailbox_full:${box.id}:${level}:${now.toISOString()}`, payload: { mailboxId: box.id, address: box.address, percent, used: quota.used, limit: quota.limit } });
  }
}

/** "1024.5" or "unlimited". */
const megabytes = z.union([z.number(), z.string()]).transform((v) => (Number.isFinite(Number(v)) && v !== "" ? Number(v) : null));
const answer = z.object({
  status: z.coerce.number(),
  errors: z.array(z.string()).nullish(),
  data: z.array(z.object({ email: z.string(), diskused: megabytes, diskquota: megabytes })).nullish(),
});

/** Asks cPanel for all mailboxes of an account: UAPI, Email::list_pops_with_disk. */
export async function askCpanel(o: { url: string; user: string; token: string; signal?: AbortSignal }, get: Fetcher = safeFetch) {
  const { status, body } = await get(new URL("/execute/Email/list_pops_with_disk", o.url).href, { headers: { authorization: `cpanel ${o.user}:${o.token}`, accept: "application/json" }, timeoutMs: 30_000, signal: o.signal });
  if (status === 401 || status === 403) throw new Error("cPanel refused the username or the API token");
  if (status !== 200) throw new Error(`cPanel answered HTTP ${status}`);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    // Usually the sign-in page.
    throw new Error("That address didn't answer like cPanel. It usually ends with :2083");
  }
  const parsed = answer.safeParse(json);
  if (!parsed.success) throw new Error("cPanel answered something we don't understand");
  if (parsed.data.status !== 1) throw new Error(`cPanel said: ${(parsed.data.errors?.[0] ?? "no reason").slice(0, 200)}`);
  // It writes 0 for "no limit" too.
  return new Map((parsed.data.data ?? []).map((m) => [m.email.toLowerCase(), { used: m.diskused, limit: m.diskquota || null }]));
}

/** Every day: how full the mailboxes are, for the sites whose email is in an account with a cPanel token. */
export async function refreshQuotas({ workspaceId, signal }: JobContext, get: Fetcher = safeFetch): Promise<JobResult> {
  const accounts = await db.select().from(vaultAccounts).where(and(eq(vaultAccounts.workspaceId, workspaceId), isNull(vaultAccounts.archivedAt), isNotNull(vaultAccounts.apiTokenEnc), isNotNull(vaultAccounts.cpanelUrl)));
  const result: JobResult = { processed: 0, errors: [] };
  for (const a of accounts) {
    signal.throwIfAborted();
    const boxes = (await db
      .select({ box: siteMailboxes })
      .from(siteMailboxes)
      .innerJoin(vaultAccountSites, and(eq(vaultAccountSites.siteId, siteMailboxes.siteId), eq(vaultAccountSites.role, "email_hosting")))
      .innerJoin(sites, and(eq(sites.id, siteMailboxes.siteId), isNull(sites.archivedAt)))
      .where(and(eq(vaultAccountSites.accountId, a.id), isNull(siteMailboxes.archivedAt)))).map((r) => r.box);
    if (!boxes.length) continue;
    const failed = async (box: Box, message: string) => void (await db.update(siteMailboxes).set({ quotaError: message, quotaCheckedAt: new Date() }).where(eq(siteMailboxes.id, box.id)));
    try {
      const found = await askCpanel({ url: a.cpanelUrl!, user: a.cpanelUser ?? "", token: decrypt(a.apiTokenEnc!, place({ type: "account", id: a.id }, "api_token")), signal }, get);
      for (const box of boxes) {
        const quota = found.get(box.address);
        if (quota) await db.transaction((tx) => noteQuota(tx, box, quota, "cpanel"));
        else await failed(box, `${a.name} has no mailbox with this address`);
        result.processed++;
      }
    } catch (err) {
      signal.throwIfAborted();
      const message = err instanceof UserError ? err.message : describeError(err);
      for (const box of boxes) await failed(box, message.slice(0, 300));
      result.errors.push({ message: `${a.name}: ${message}`.slice(0, 500) });
    }
  }
  return result;
}
