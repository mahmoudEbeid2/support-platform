import { randomUUID } from "node:crypto";
import { and, asc, eq, gt, inArray, isNotNull, isNull, lte, notInArray, or, sql } from "drizzle-orm";
import pLimit from "p-limit";
import { logActivity } from "@/core/activity/service";
import { loadCurrentUser } from "@/core/auth/context";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { emitEvent } from "@/core/events/service";
import { canEverywhere } from "@/core/permissions/can";
import { users } from "@/core/users/schema";
import { workspaces } from "@/core/workspaces/schema";
import { publicAddress, within } from "../login/connect";
import { cleanupPolicies, cleanupRuns, mailboxCleanups, siteMailboxes } from "../schema";
import { KEEP_DAYS, mailboxesText, POLICY_MAX, problemOf, summaryText, type RunRow, type RunSummary } from "./many";
import { nextTime, POLICY_MODE } from "./policies";
import { closeRun, createRun, launch, LEFT_OUT, rowsOf, type Run } from "./runs";
import { wiped, type Cleanup } from "./service";
import { LEASE, preview, waiting, work, type WorkDeps } from "./work";
import { howText, MB, messagesText, READY_MINUTES, rulesText, sizeText } from "./words";

const c = mailboxCleanups;
const r = cleanupRuns;
const p = cleanupPolicies;

/** In parallel, for one workspace. On each of them it is one mailbox at a time. */
const SERVERS = 2;

/** One step: starts the policies that are due, works on one mailbox, and moves the runs on. Two of these go at once. */
export async function runMany(workspaceId: string, deps: WorkDeps = {}): Promise<boolean> {
  await startDue(workspaceId);
  await findHosts(workspaceId, deps);
  const next = await claim(workspaceId);
  if (next) {
    if (next.state === "preview") await preview(next, deps, await optionsOf(next));
    else await work(next, deps);
  }
  await advance(workspaceId);
  return !!next;
}

/* ---------- Policies ---------- */

/** One at a time: they share mailboxes. The next one waits until this one is over. */
export async function startDue(workspaceId: string, now = new Date()) {
  const [due] = await db.select({ id: p.id }).from(p).where(and(eq(p.workspaceId, workspaceId), eq(p.enabled, true), lte(p.nextAt, now))).limit(1);
  if (!due) return;
  await db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cleanup:policies:${workspaceId}`}))`);
    if (await tx.$count(r, and(eq(r.workspaceId, workspaceId), isNotNull(r.policyName), inArray(r.state, ["preview", "running"])))) return;
    const [policy] = await tx.select().from(p).where(and(eq(p.workspaceId, workspaceId), eq(p.enabled, true), lte(p.nextAt, now))).orderBy(asc(p.nextAt), asc(p.createdAt)).limit(1).for("update");
    if (!policy) return;
    const [w] = await tx.select({ timezone: workspaces.timezone }).from(workspaces).where(eq(workspaces.id, workspaceId));
    const about = { id: policy.id, name: policy.name, every: policy.every, dry: policy.dryRun || !policy.tried };
    const user = await loadCurrentUser(policy.savedBy);
    const failed = async (error: string) => {
      const [run] = await tx.insert(r).values({ workspaceId, policyId: policy.id, policyName: policy.name, every: policy.every, dry: about.dry, createdBy: policy.savedBy, scope: policy.scope, rules: policy.rules, what: rulesText(policy.rules), state: "failed", error, finishedAt: now }).returning();
      await tellPolicy(tx, run!, NOTHING, [], error);
    };
    // It has their rights, so it ends with them.
    if (!user || user.workspace.id !== workspaceId || !canEverywhere(user, "vault.cleanup")) {
      await tx.update(p).set({ enabled: false, nextAt: null }).where(eq(p.id, policy.id));
      return failed("Who saved this policy may not clean up mailboxes any more, so it was switched off. Someone else has to switch it on.");
    }
    await tx.update(p).set({ nextAt: nextTime(policy, w!.timezone, now) }).where(eq(p.id, policy.id));
    try {
      // Apart, so what went wrong can still be written down.
      await tx.transaction((inner) => createRun(inner, user, { scope: policy.scope, rules: policy.rules, policy: about }));
    } catch (err) {
      console.error("[cleanup] a policy didn't start:", (err as Error).name);
      await failed(err instanceof UserError ? err.message : "It couldn't start. The next run tries again.");
    }
  });
}

/** What a policy may take, and what it leaves in the trash. */
async function optionsOf(row: Cleanup) {
  const [run] = await db.select({ policy: r.policyName }).from(r).where(eq(r.id, row.runId!));
  if (!run?.policy) return {};
  // A message keeps its old date in the trash. Without this, moving it there and emptying the trash would be deleting it for good.
  const days = Math.max(KEEP_DAYS, row.rules.olderDays ?? 0, (row.rules.olderMonths ?? 0) * 31);
  const moved = await db.select({ into: c.intoTrash }).from(c).where(and(eq(c.mailboxId, row.mailboxId), isNotNull(c.intoTrash), or(isNull(c.finishedAt), gt(c.finishedAt, new Date(Date.now() - days * 86_400_000)))));
  return { max: POLICY_MAX, keep: moved.map((x) => x.into!) };
}

/* ---------- One mailbox at a time on each server ---------- */

/** Ten names can be one server, so they go by its address. */
async function findHosts(workspaceId: string, { resolve = publicAddress }: WorkDeps) {
  const rows = await db.selectDistinct({ name: siteMailboxes.incomingHost }).from(c).innerJoin(siteMailboxes, eq(siteMailboxes.id, c.mailboxId)).where(and(eq(c.workspaceId, workspaceId), isNotNull(c.runId), isNull(c.host), inArray(c.state, ["preview", "running"])));
  const some = pLimit(5);
  await Promise.all(rows.map(({ name }) => some(async () => {
    // A name that leads nowhere says so itself when it is its turn.
    const host = await within(10_000, resolve(name), () => undefined).catch(() => name);
    await db.update(c).set({ host }).where(and(eq(c.workspaceId, workspaceId), isNotNull(c.runId), isNull(c.host), inArray(c.mailboxId, db.select({ id: siteMailboxes.id }).from(siteMailboxes).where(eq(siteMailboxes.incomingHost, name)))));
  })));
}

const OPEN = and(isNotNull(c.runId), inArray(c.state, ["preview", "running"]));
async function claim(workspaceId: string): Promise<Cleanup | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`cleanup:runs:${workspaceId}`}))`);
    const busy = (await tx.selectDistinct({ host: c.host }).from(c).where(and(eq(c.workspaceId, workspaceId), OPEN, gt(c.leaseUntil, sql`now()`)))).map((x) => x.host!);
    if (busy.length >= SERVERS) return null;
    const [next] = await tx.select({ id: c.id }).from(c).where(and(eq(c.workspaceId, workspaceId), OPEN, isNotNull(c.host), waiting, busy.length ? notInArray(c.host, busy) : undefined))
      .orderBy(sql`${c.nextAt} nulls first`, asc(c.createdAt), asc(c.id)).limit(1).for("update", { skipLocked: true });
    if (!next) return null;
    const [row] = await tx.update(c).set({ lease: randomUUID(), leaseUntil: LEASE }).where(eq(c.id, next.id)).returning();
    return row!;
  });
}

/* ---------- From one step to the next ---------- */

async function advance(workspaceId: string) {
  const open = await db.select({ id: r.id }).from(r).where(and(eq(r.workspaceId, workspaceId), inArray(r.state, ["preview", "ready", "running"])));
  for (const { id } of open) {
    await db.transaction(async (tx) => {
      const [run] = await tx.select().from(r).where(eq(r.id, id)).for("update", { skipLocked: true });
      if (!run) return;
      if (run.state === "ready") return void (run.expiresAt && run.expiresAt < new Date() && (await closeRun(tx, run, "expired")));
      if (await tx.$count(c, and(eq(c.runId, id), eq(c.state, run.state as "preview" | "running")))) return;
      if (run.state === "running") return finalize(tx, run);
      if (run.state !== "preview") return;
      if (!run.policyName) {
        const expiresAt = new Date(Date.now() + READY_MINUTES * 60_000);
        await tx.update(c).set({ expiresAt }).where(and(eq(c.runId, id), eq(c.state, "ready")));
        return void (await tx.update(r).set({ state: "ready", expiresAt }).where(eq(r.id, id)));
      }
      const rows = await tx.select().from(c).where(and(eq(c.runId, id), eq(c.state, "ready"))).orderBy(asc(c.id)).for("update");
      if (run.dry) {
        for (const row of rows) await tx.update(c).set({ state: "done", finishedAt: new Date(), ...wiped(row.found) }).where(eq(c.id, row.id));
        return finalize(tx, run);
      }
      if (!(await launch(tx, run, rows.map((row) => ({ row })), POLICY_MODE))) return finalize(tx, { ...run, mode: POLICY_MODE });
    });
  }
}

const NOTHING: RunSummary = { mailboxes: 0, sites: 0, messages: 0, bytes: 0, freed: 0, failed: 0, skipped: 0, more: 0 };
const counted = (x: RunRow, dry: boolean) => (dry ? { messages: x.messages, bytes: x.bytes } : x.done);
const isFailed = (x: RunRow) => x.state === "failed" || (x.state === "done" && !!problemOf(x));

/** All of its mailboxes are over: says it once, with all the numbers. */
async function finalize(tx: Tx, run: Run) {
  const rows = await rowsOf(tx, [run.id]);
  const some = rows.filter((x) => counted(x, run.dry).messages);
  const sum = (f: (x: RunRow) => number) => some.reduce((n, x) => n + f(x), 0);
  const failed = rows.filter(isFailed);
  const summary: RunSummary = {
    mailboxes: some.length, sites: new Set(some.map((x) => x.siteId)).size, messages: sum((x) => counted(x, run.dry).messages), bytes: sum((x) => counted(x, run.dry).bytes), freed: sum((x) => x.done.freed),
    failed: failed.length, skipped: run.skipped.length + rows.filter((x) => x.state === "cancelled" && x.error && x.error !== LEFT_OUT).length, more: rows.filter((x) => x.more).length,
  };
  const state = run.cancelAsked ? "cancelled" : "done";
  await tx.update(r).set({ state, summary, finishedAt: new Date() }).where(eq(r.id, run.id));
  const [by] = await tx.select({ name: users.name, email: users.email }).from(users).where(eq(users.id, run.createdBy));
  const bySite = [...new Map(rows.map((x) => [x.siteId, x.site]))].map(([siteId, site]) => {
    const own = rows.filter((x) => x.siteId === siteId);
    const done = own.filter((x) => counted(x, run.dry).messages);
    return { siteId, site, own, done, messages: done.reduce((n, x) => n + counted(x, run.dry).messages, 0), bytes: done.reduce((n, x) => n + counted(x, run.dry).bytes, 0) };
  }).filter((s) => s.messages || s.own.some(isFailed));
  await logActivity(tx, {
    workspaceId: run.workspaceId, actor: run.policyName ? { id: null, label: `Policy “${run.policyName}”` } : { id: run.createdBy, label: by!.email },
    action: run.dry ? "mailbox.run_dry" : "mailbox.run", target: { type: "cleanup_run", id: run.id, name: mailboxesText(summary.mailboxes) },
    data: { what: `${messagesText(summary.messages)}, ${sizeText(summary.bytes)} (${run.what})`, sites: bySite.filter((s) => s.messages).map((s) => `${s.site}: ${messagesText(s.messages)}, ${sizeText(s.bytes)}`), ...(state === "cancelled" && { ended: "stopped by hand" }), ...(summary.failed && { problems: mailboxesText(summary.failed) }) },
  });
  if (run.policyName) {
    if (run.dry && run.policyId && state === "done") await tx.update(p).set({ tried: true }).where(and(eq(p.id, run.policyId), eq(p.tried, false)));
    // Only mailboxes that should have worked. That others were never given isn't news every week.
    return tellPolicy(tx, run, summary, failed.map((x) => `${x.address}: ${problemOf(x)}`), null);
  }
  for (const s of bySite) {
    const problems = s.own.filter(isFailed);
    const folders = s.done.flatMap((x) => x.folders);
    await emitEvent(tx, {
      workspaceId: run.workspaceId, module: "vault", siteId: s.siteId, type: "vault.site_cleaned", dedupeKey: `vault.site_cleaned:${run.id}:${s.siteId}`,
      payload: {
        who: by!.name || by!.email, mailboxes: s.done.length, what: run.what, how: howText(folders, run.mode!), messages: s.messages, bytes: s.bytes, freed: s.done.reduce((n, x) => n + x.done.freed, 0), cancelled: state === "cancelled",
        list: s.done.slice(0, 20).map((x) => `${x.address}: ${messagesText(x.done.messages)}, ${sizeText(x.done.bytes)}`), problems: problems.slice(0, 20).map((x) => `${x.address}: ${problemOf(x)}`),
      },
    });
  }
}

const tellPolicy = (tx: Tx, run: Run, summary: RunSummary, problems: string[], error: string | null) =>
  emitEvent(tx, {
    workspaceId: run.workspaceId, module: "vault", type: "vault.policy_run", dedupeKey: `vault.policy_run:${run.id}`,
    payload: { policy: run.policyName, every: run.every, dry: run.dry, cancelled: run.cancelAsked, what: run.what, text: summaryText(summary, run.dry), ...summary, movedMb: Math.round((summary.bytes - summary.freed) / MB), problems: problems.slice(0, 20), error },
  });
