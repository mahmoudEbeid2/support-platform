import { and, asc, eq, inArray, isNull, lt, notInArray, sql } from "drizzle-orm";
import pLimit from "p-limit";
import { getDomain } from "tldts";
import { logUserAction } from "@/core/activity/service";
import { limitTo } from "@/core/auth/rate-limit";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { closeEvents, emitEvent } from "@/core/events/service";
import { isPublicIp } from "@/core/http/safe-fetch";
import type { JobContext, JobResult } from "@/core/modules/types";
import { authorize, can, type CurrentUser } from "@/core/permissions/can";
import { seedInbox, spamhausKey } from "@/core/settings/sending";
import { sites } from "@/core/sites/schema";
import { findMailbox } from "../items";
import { assertMayTest, passwordOf } from "../login/service";
import { mailListings, siteMailboxes } from "../schema";
import { checkAuth, senderOf } from "./auth";
import { liveMailDns, type MailDns } from "./dns";
import { blocklists, isSpamhaus } from "./lists";
import { checkSeed, sendAndLook, type SeedDeps } from "./seed";
import { checkLabel, testLabel, type ListState, type SpamCheck, type SpamTest } from "./words";

type Box = typeof siteMailboxes.$inferSelect;
const registrableDomain = (domain: string) => getDomain(domain) ?? domain;
export const MINUTES_BETWEEN = 10;
/** A test takes at most about three minutes. After this the worker was restarted in the middle of it. */
const LOST_MINUTES = 6;

export interface CheckDeps { dns?: MailDns }

/* ---------- SPF, DKIM and the lists ---------- */

/** One for a whole run: the same server or domain is asked about only once. */
async function checker(workspaceId: string, { dns = liveMailDns }: CheckDeps = {}) {
  const ask = blocklists(dns, await spamhausKey(workspaceId));
  const asked = new Map<string, Promise<ListState[]>>();
  const listsOf = (kind: "ip" | "domain", target: string) => {
    const known = asked.get(target);
    if (known) return known;
    const found = ask(kind, target);
    asked.set(target, found);
    return found;
  };
  return async (box: Box): Promise<SpamCheck> => {
    const domain = box.address.split("@")[1]!;
    const sender = senderOf(box.outgoingHost)?.name ?? null;
    // Where a real email came from is better than where the server is. The big ones use another address every time.
    const seen = box.spamTest?.ip;
    const ip = sender ? null : ((seen && isPublicIp(seen) ? seen : box.outgoingHost ? (await dns.a(box.outgoingHost).catch(() => [])).find(isPublicIp) : null) ?? null);
    const [items, ofIp, ofDomain] = await Promise.all([checkAuth({ box, ip, test: box.spamTest, dns }), ip ? listsOf("ip", ip) : [], listsOf("domain", registrableDomain(domain))]);
    return { domain, ip, sender, items, lists: [...ofIp, ...ofDomain] };
  };
}

interface Used { siteId: string; mailboxId: string }
/** Writes down where a target is listed now, and tells people about what is new. `used`: the mailboxes that send with it. */
async function noteListing(tx: Tx, workspaceId: string, kind: "ip" | "domain", target: string, states: ListState[], used: Used[], by?: string) {
  const key = { workspaceId, kind, target };
  await tx.insert(mailListings).values(key).onConflictDoNothing();
  const [row] = await tx.select().from(mailListings).where(and(eq(mailListings.workspaceId, workspaceId), eq(mailListings.kind, kind), eq(mailListings.target, target))).for("update");
  const before = row!.lists;
  const listed = states.filter((s) => s.state === "listed").map((s) => s.list);
  // A list that doesn't answer says nothing about what we knew.
  const silent = states.filter((s) => s.state === "unknown").map((s) => s.list);
  const lists = [...listed, ...before.filter((l) => silent.includes(l))];
  await tx.update(mailListings).set({ lists, updatedAt: new Date() }).where(eq(mailListings.id, row!.id));
  const added = lists.filter((l) => !before.includes(l));
  // One open problem for each target: a new list takes the place of the old news.
  if (before.length && (added.length || !lists.length)) await closeEvents(tx, { workspaceId, module: "vault", types: ["vault.mail_listed"], payload: { target } });
  if (!added.length) return;
  const siteIds = [...new Set(used.map((u) => u.siteId))];
  const [first] = used;
  await emitEvent(tx, {
    workspaceId, module: "vault", type: "vault.mail_listed", dedupeKey: `vault.mail_listed:${target}:${crypto.randomUUID()}`,
    // Of one site, or of the server that several of them share.
    ...(siteIds.length === 1 && { siteId: siteIds[0] }),
    payload: { target, kind, lists, spamhaus: added.some(isSpamhaus), sites: siteIds.length, siteId: first!.siteId, mailboxId: first!.mailboxId, ...(siteIds.length > 1 && { siteIds }) },
    except: by,
  });
}

/** The mailboxes that are looked at: those of sites we still have. */
const boxesOf = async (workspaceId: string) =>
  (await db.select({ box: siteMailboxes }).from(siteMailboxes).innerJoin(sites, and(eq(sites.id, siteMailboxes.siteId), isNull(sites.archivedAt)))
    .where(and(eq(siteMailboxes.workspaceId, workspaceId), isNull(siteMailboxes.archivedAt))).orderBy(asc(siteMailboxes.address), asc(siteMailboxes.id))).map((r) => r.box);

const targetsOf = (check: SpamCheck) => [...(check.ip ? [{ kind: "ip" as const, target: check.ip }] : []), { kind: "domain" as const, target: registrableDomain(check.domain) }];

const saveCheck = (tx: Tx, box: Box, check: SpamCheck, now: Date) =>
  tx.update(siteMailboxes).set({ spamCheck: check, spamCheckedAt: now }).where(and(eq(siteMailboxes.id, box.id), eq(siteMailboxes.address, box.address), eq(siteMailboxes.outgoingHost, box.outgoingHost), eq(siteMailboxes.incomingHost, box.incomingHost)));

/** Every day. Only DNS questions. */
export async function checkAllSpam({ workspaceId, signal }: JobContext, deps?: CheckDeps): Promise<JobResult> {
  const boxes = await boxesOf(workspaceId);
  const check = await checker(workspaceId, deps);
  const limit = pLimit(4);
  const result: JobResult = { processed: 0, errors: [] };
  const found = new Map<string, { kind: "ip" | "domain"; target: string; states: ListState[]; used: Used[] }>();
  await Promise.all(boxes.map((box) => limit(async () => {
    if (signal.aborted) return;
    try {
      const c = await check(box);
      await db.transaction((tx) => saveCheck(tx, box, c, new Date()));
      for (const { kind, target } of targetsOf(c)) {
        const entry = found.get(target) ?? { kind, target, states: c.lists.filter((l) => l.target === target), used: [] as Used[] };
        entry.used.push({ siteId: box.siteId, mailboxId: box.id });
        found.set(target, entry);
      }
      result.processed++;
    } catch (err) {
      result.errors.push({ message: `${box.address}: ${(err as Error).message}`.slice(0, 300) });
    }
  })));
  signal.throwIfAborted();
  for (const { kind, target, states, used } of found.values()) await db.transaction((tx) => noteListing(tx, workspaceId, kind, target, states, used));
  // Nobody sends with these any more. When something failed, we don't know that.
  if (!result.errors.length) {
    const kept = [...found.keys()];
    const gone = await db.delete(mailListings).where(and(eq(mailListings.workspaceId, workspaceId), kept.length ? notInArray(mailListings.target, kept) : undefined)).returning();
    for (const { target, lists } of gone) if (lists.length) await closeEvents(db, { workspaceId, module: "vault", types: ["vault.mail_listed"], payload: { target } });
  }
  return result;
}

/** What a check of one mailbox found, saved and told like the daily one. */
async function checkOne(box: Box, deps?: CheckDeps, by?: string) {
  const found = await (await checker(box.workspaceId, deps))(box);
  // Who else sends with the same server or domain.
  const others = (await boxesOf(box.workspaceId)).filter((b) => b.id !== box.id);
  await db.transaction(async (tx) => {
    await saveCheck(tx, box, found, new Date());
    for (const { kind, target } of targetsOf(found)) {
      const used = [box, ...others.filter((b) => (kind === "ip" ? b.spamCheck?.ip === target : registrableDomain(b.address.split("@")[1]!) === target))].map((b) => ({ siteId: b.siteId, mailboxId: b.id }));
      await noteListing(tx, box.workspaceId, kind, target, found.lists.filter((l) => l.target === target), used, by);
    }
  });
  return found;
}

/** SPF, DKIM, DMARC and the blocklists, now. It doesn't log in anywhere, so whoever sees the mailbox can do it. */
export async function checkSpam(user: CurrentUser, id: string, deps?: CheckDeps) {
  authorize(user, "vault.read");
  const box = await findMailbox(db, user, id);
  if (box.archivedAt) throw new UserError("Restore the mailbox first.");
  await limitTo([{ key: `spamcheck:user:${user.id}`, max: 10, minutes: 1 }, { key: `spamcheck:box:${id}`, max: 3, minutes: 1 }], "Too many checks at once. Wait a minute and try again.");
  const found = await checkOne(box, deps, user.id);
  const label = checkLabel([found])!;
  await logUserAction(db, user, { action: "mailbox.spam_check", target: { type: "mailbox", id, name: box.address }, data: { result: label.text } });
  return { address: box.address, check: found, label };
}

/* ---------- A real email ---------- */

/** Puts a test in the line. The worker sends it: it can take two minutes. */
export async function requestSpamTest(user: CurrentUser, id: string) {
  const box = await findMailbox(db, user, id);
  await assertMayTest(db, user, id);
  if (box.archivedAt) throw new UserError("Restore the mailbox first.");
  if (!box.secretEnc || !box.outgoingHost) throw new UserError("Save a password and an outgoing server for this mailbox first.");
  if (!(await seedInbox(user.workspace.id))) throw new UserError(can(user, "settings.email") ? "First set up the spam test inbox, under Settings, Email." : "There is no spam test inbox yet. An Owner can set it up under Settings, Email.");
  if (box.spamTestState === "queued" || box.spamTestState === "running") throw new UserError("A test is running already.");
  await limitTo([{ key: `spamtest:box:${id}`, max: 1, minutes: MINUTES_BETWEEN }], `Only one spam test every ${MINUTES_BETWEEN} minutes for each mailbox. Too many of them look like spam.`);
  await db.transaction(async (tx) => {
    await tx.update(siteMailboxes).set({ spamTestState: "queued", spamTestAt: new Date() }).where(eq(siteMailboxes.id, id));
    await logUserAction(tx, user, { action: "mailbox.spam_test", target: { type: "mailbox", id, name: box.address } });
  });
  return box.address;
}

/** The worker looks here every few seconds. */
export async function runSpamTests(workspaceId: string, deps: { send?: typeof sendAndLook; seed?: SeedDeps & { security?: "none" }; dns?: MailDns } = {}) {
  const mine = eq(siteMailboxes.workspaceId, workspaceId);
  // Not sent again: the first one may have gone out.
  await db.update(siteMailboxes).set({ spamTestState: "failed" }).where(and(mine, eq(siteMailboxes.spamTestState, "running"), lt(siteMailboxes.spamTestAt, new Date(Date.now() - LOST_MINUTES * 60_000))));
  const next = db.select({ id: siteMailboxes.id }).from(siteMailboxes).where(and(mine, eq(siteMailboxes.spamTestState, "queued"))).orderBy(asc(siteMailboxes.spamTestAt)).limit(5).for("update", { skipLocked: true });
  const boxes = await db.update(siteMailboxes).set({ spamTestState: "running", spamTestAt: sql`now()` }).where(inArray(siteMailboxes.id, next)).returning();
  if (!boxes.length) return 0;
  const seed = await seedInbox(workspaceId);
  await Promise.all(boxes.map(async (box) => {
    let result: SpamTest | null = null;
    try {
      // It can be archived or changed since they asked.
      if (seed && box.secretEnc && !box.archivedAt) result = await (deps.send ?? sendAndLook)(box, passwordOf(box), seed, deps.seed);
    } catch {
      console.error("[spam-tests] a test stopped");
    }
    const [after] = await db.update(siteMailboxes).set({ spamTestState: result && !result.error ? "done" : "failed", ...(result && { spamTest: result }) }).where(and(eq(siteMailboxes.id, box.id), eq(siteMailboxes.spamTestState, "running"))).returning();
    // Now we know which key and which address it really uses.
    if (after && result?.folder && result.folder !== "missing") await checkOne(after, { dns: deps.dns }).catch((err: Error) => console.error("[spam-tests]", err.message));
  }));
  return boxes.length;
}

/** From the settings page: whether we can get into our own inbox. */
export async function testSeedInbox(user: CurrentUser, check = checkSeed) {
  authorize(user, "settings.email");
  const seed = await seedInbox(user.workspace.id);
  if (!seed) throw new UserError("Save the address, the server and the password first.");
  await limitTo([{ key: `seedtest:${user.workspace.id}`, max: 5, minutes: 1 }], "Too many tests at once. Wait a minute and try again.");
  const problem = await check(seed);
  if (problem) throw new UserError(problem);
  return "The login works, and both folders are there.";
}

/* ---------- For a whole site ---------- */

export type SiteSpam = NonNullable<Awaited<ReturnType<typeof siteSpam>>>;
/** In one line, for the cards. Null: there is no mailbox, or this person doesn't see them. */
export async function siteSpam(user: CurrentUser, siteId: string) {
  if (!can(user, "vault.read", { siteId })) return null;
  const boxes = await db.select({ check: siteMailboxes.spamCheck, checkedAt: siteMailboxes.spamCheckedAt, test: siteMailboxes.spamTest }).from(siteMailboxes).where(and(eq(siteMailboxes.workspaceId, user.workspace.id), eq(siteMailboxes.siteId, siteId), isNull(siteMailboxes.archivedAt)));
  if (!boxes.length) return null;
  const inSpam = boxes.filter((b) => b.test && testLabel(b.test).tone === "bad").length;
  const label = checkLabel(boxes.map((b) => b.check));
  const checkedAt = boxes.flatMap((b) => b.checkedAt ?? []).sort((a, b) => b.getTime() - a.getTime())[0] ?? null;
  return { mailboxes: boxes.length, inSpam, checkedAt, tone: inSpam ? ("bad" as const) : (label?.tone ?? ("off" as const)), text: [label?.text ?? "Not checked yet", inSpam && `${inSpam === 1 ? "a test email" : `test emails of ${inSpam} mailboxes`} landed in spam`].filter(Boolean).join(" · ") };
}
