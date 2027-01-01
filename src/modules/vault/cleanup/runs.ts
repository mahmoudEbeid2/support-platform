import { and, asc, desc, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { limitTo } from "@/core/auth/rate-limit";
import { db, type Executor, type Tx } from "@/core/db/client";
import { isUniqueViolation } from "@/core/db/errors";
import { ForbiddenError, UserError } from "@/core/errors";
import { authorize, can, canEverywhere, type CurrentUser } from "@/core/permissions/can";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { uuid } from "@/core/validation";
import { given, visibleMailboxes } from "../items";
import { LOGIN_WORDS } from "../login/words";
import { cleanupRuns, mailboxCleanups, siteMailboxes } from "../schema";
import { serverKey } from "./find";
import { DELETE_ALL, mailboxesText, MAX_MAILBOXES, noTrash, sitesText, type Every, type RunRow, type RunView, type Scope, type Skipped } from "./many";
import { copying, LOOKED_AGAIN, manyRulesInput, need, unfit, WHO, wiped, type Cleanup } from "./service";
import { bytesFreed, CLEANUP_MODES, OPEN_STATES, rulesText, type CleanupMode, type CleanupRules } from "./words";

const c = mailboxCleanups;
const r = cleanupRuns;
const m = siteMailboxes;
export type Run = typeof cleanupRuns.$inferSelect;
type Box = typeof siteMailboxes.$inferSelect;

const ids = z.array(uuid).min(1, "Choose at least one.").max(2000).transform((list) => [...new Set(list)]);
export const scopeInput: z.ZodType<Scope> = z.discriminatedUnion("kind", [z.object({ kind: z.literal("all") }), z.object({ kind: z.literal("sites"), ids }), z.object({ kind: z.literal("mailboxes"), ids })]);

/* ---------- Which mailboxes ---------- */

interface Found { box: Box; site: string; why: string | null }
const PASSWORD = `${LOGIN_WORDS.auth}, says the last test of its login.`;

/** All that this person sees of it, and why some can't be cleaned up. `policy`: nobody is there to read "you". */
async function mailboxesOf(ex: Executor, user: CurrentUser, scope: Scope, policy: boolean): Promise<Found[]> {
  const rows = await ex.select({ box: m, site: sites.name }).from(m).innerJoin(sites, eq(sites.id, m.siteId))
    .where(and(visibleMailboxes(user), isNull(m.archivedAt), isNull(sites.archivedAt), scope.kind === "sites" ? inArray(m.siteId, scope.ids) : scope.kind === "mailboxes" ? inArray(m.id, scope.ids) : undefined))
    .orderBy(asc(sites.name), asc(m.address));
  const own = new Set((await given(user, "mailbox")).map((x) => x.id));
  const why = (box: Box) =>
    !can(user, "vault.cleanup", { siteId: box.siteId }) ? (policy ? "Who saved the policy may not clean up mailboxes of this site." : "You may not clean up mailboxes of this site.")
      : !user.isOwner && !own.has(box.id) ? (policy ? "Who saved the policy wasn't given this mailbox." : "You weren't given this mailbox.")
        // One more wrong password for each mailbox can get us blocked on the whole server.
        : unfit(box) ?? (box.loginStatus === "failed" && box.loginResult?.incoming.kind === "auth" ? PASSWORD : null);
  return rows.map(({ box, site }) => ({ box, site, why: why(box) }));
}

export interface NewRun { scope: Scope; rules: CleanupRules; policy?: { id: string; name: string; every: Every; dry: boolean } }

/** Puts a look at each mailbox in the line. Who may do it is up to the caller. */
export async function createRun(tx: Tx, user: CurrentUser, { scope, rules, policy }: NewRun): Promise<string> {
  const found = await mailboxesOf(tx, user, scope, !!policy);
  if (!policy && !found.length) throw new UserError("There are no mailboxes here.");
  if (found.length > MAX_MAILBOXES) throw new UserError(`These are ${mailboxesText(found.length)}, and ${MAX_MAILBOXES} can be cleaned up at once. Choose some sites.`);
  const fit = found.filter((f) => !f.why);
  const open = fit.length ? await tx.select({ row: c, policy: r.policyName, run: { copyState: r.copyState, copyAt: r.copyAt } }).from(c).leftJoin(r, eq(r.id, c.runId)).where(and(inArray(c.mailboxId, fit.map((f) => f.box.id)), inArray(c.state, [...OPEN_STATES]))).orderBy(asc(c.id)).for("update", { of: c }) : [];
  for (const f of fit) {
    const o = open.find((x) => x.row.mailboxId === f.box.id);
    if (!o) continue;
    if (o.row.state === "running") f.why = "It is being cleaned up already.";
    else if (o.policy) f.why = "A cleanup policy is looking at it right now.";
    else if (policy) f.why = "Someone was about to clean it up by hand.";
    else if (copying(o.row) || (o.run && copying(o.run))) f.why = "A copy of its emails is being downloaded.";
  }
  const take = fit.filter((f) => !f.why);
  const old = open.filter((o) => take.some((f) => f.box.id === o.row.mailboxId)).map((o) => o.row.id);
  if (old.length) await tx.update(c).set({ state: "cancelled", error: LOOKED_AGAIN, finishedAt: new Date(), ...wiped(null) }).where(inArray(c.id, old));
  const skipped = found.flatMap((f): Skipped[] => (f.why ? [{ mailboxId: f.box.id, address: f.box.address, siteId: f.box.siteId, site: f.site, why: f.why }] : []));
  const shared = { workspaceId: user.workspace.id, createdBy: user.id, rules, what: rulesText(rules) };
  const [run] = await tx.insert(r).values({ ...shared, scope, skipped, policyId: policy?.id, policyName: policy?.name, every: policy?.every, dry: policy?.dry ?? false }).returning({ id: r.id });
  if (take.length) await tx.insert(c).values(take.map((f) => ({ ...shared, runId: run!.id, mailboxId: f.box.id, server: serverKey(f.box) })));
  return run!.id;
}

/** Only looks. */
export async function startRunPreview(user: CurrentUser, scope: Scope, rules: CleanupRules, confirm: { confirmed: boolean }): Promise<string> {
  authorize(user, "vault.cleanup");
  need(confirm);
  const input = { scope: scopeInput.parse(scope), rules: manyRulesInput.parse(rules) };
  await limitTo([{ key: `cleanup:run:${user.id}`, max: 10, minutes: 10 }], "Too many previews at once. Wait some minutes and try again.");
  try {
    return await db.transaction(async (tx) => {
      // The last one they made and didn't use.
      for (const run of await tx.select().from(r).where(and(eq(r.createdBy, user.id), isNull(r.policyName), inArray(r.state, ["preview", "ready"]))).for("update")) {
        if (!copying(run)) await closeRun(tx, run, "cancelled");
      }
      return createRun(tx, user, input);
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new UserError("Someone else just started to clean up one of these mailboxes. Try again.");
    throw err;
  }
}

/** Before anything was changed. */
export async function closeRun(tx: Tx, run: Run, state: "cancelled" | "expired") {
  await tx.update(c).set({ state, finishedAt: new Date(), ...wiped(null) }).where(and(eq(c.runId, run.id), inArray(c.state, ["preview", "ready"])));
  await tx.update(r).set({ state, finishedAt: new Date() }).where(eq(r.id, run.id));
}

/* ---------- One of them ---------- */

/** Who started it, the Owners, and for a policy whoever may change it. */
async function findRun(ex: Executor, user: CurrentUser, id: string, { lock = false } = {}) {
  authorize(user, "vault.cleanup");
  const query = ex.select().from(r).where(and(eq(r.id, id), eq(r.workspaceId, user.workspace.id)));
  const [run] = z.uuid().safeParse(id).success ? await (lock ? query.for("update") : query) : [];
  if (!run || !(run.policyName ? canEverywhere(user, "vault.cleanup") : user.isOwner || run.createdBy === user.id)) throw new UserError("This clean-up isn't there any more.");
  return run;
}

const isReady = (run: Run) => run.state === "ready" && !(run.expiresAt && run.expiresAt < new Date());
function assertOurs(user: CurrentUser, run: Run) {
  if (run.createdBy !== user.id || run.policyName) throw new ForbiddenError("Someone else made this preview. Make your own one first.");
  if (!isReady(run)) throw new UserError("This preview is too old. Make a new one.");
}

/** From here on the messages of this preview are moved or deleted. Rows that can't be are closed with the reason. How many are left. */
export async function launch(tx: Tx, run: Run, rows: { row: Cleanup; why?: string | null }[], mode: CleanupMode): Promise<number> {
  let left = 0;
  for (const { row, why: given } of rows) {
    const folders = row.found?.folders ?? [];
    const why = given ?? (noTrash({ hasTrash: !!row.found?.trash, folders }, mode) ? "It has no trash folder to move emails to." : null);
    if (why || !folders.length) await tx.update(c).set({ state: why ? "cancelled" : "done", mode: why ? null : mode, error: why, finishedAt: new Date(), ...wiped(row.found) }).where(eq(c.id, row.id));
    else {
      left++;
      await tx.update(c).set({ state: "running", mode, lease: null, leaseUntil: null, nextAt: null, tries: 0, cancelAsked: false, progress: folders.map((f) => ({ path: f.path, next: 0, messages: 0, bytes: 0 })) }).where(eq(c.id, row.id));
    }
  }
  await tx.update(r).set({ state: "running", mode, expiresAt: null }).where(eq(r.id, run.id));
  return left;
}

const offInput = z.array(uuid).max(MAX_MAILBOXES);
export const LEFT_OUT = "You left it out.";

/** `off`: the rows they unticked. */
export async function startRun(user: CurrentUser, id: string, input: { mode: CleanupMode; typed?: string; off: string[] }, confirm: { confirmed: boolean }) {
  const [mode, off] = [z.enum(CLEANUP_MODES).parse(input.mode), new Set(offInput.parse(input.off))];
  return db.transaction(async (tx) => {
    const run = await findRun(tx, user, id, { lock: true });
    need(confirm);
    assertOurs(user, run);
    if (copying(run)) throw new UserError("Wait until the copies are downloaded.");
    if (mode === "delete" && input.typed?.trim() !== DELETE_ALL) throw new UserError(`Type ${DELETE_ALL} to confirm.`);
    const rows = await tx.select().from(c).where(and(eq(c.runId, id), eq(c.state, "ready"))).orderBy(asc(c.id)).for("update");
    // What they may do can have changed since.
    const now = rows.length ? await mailboxesOf(tx, user, { kind: "mailboxes", ids: rows.map((x) => x.mailboxId) }, false) : [];
    const checked = rows.map((row) => {
      const f = now.find((x) => x.box.id === row.mailboxId);
      return { row, why: off.has(row.id) ? LEFT_OUT : !f ? "The mailbox was archived." : f.why ?? (row.server !== serverKey(f.box) ? "Its login was changed since the preview." : null) };
    });
    if (!(await launch(tx, run, checked, mode))) throw new UserError("There is nothing to clean up in what you chose.");
    const chosen = checked.filter((x) => !x.why && x.row.found!.folders.length && !noTrash({ hasTrash: !!x.row.found!.trash, folders: x.row.found!.folders }, mode)).map((x) => x.row);
    const siteOf = new Map(now.map((x) => [x.box.id, x.box.siteId]));
    await logUserAction(tx, user, {
      action: "mailbox.run_start", target: { type: "cleanup_run", id, name: mailboxesText(chosen.length) },
      data: { what: run.what, sites: sitesText(new Set(chosen.map((x) => siteOf.get(x.mailboxId))).size), how: mode === "delete" ? "deleted for good" : "moved to Trash" },
    });
    return chosen.length;
  });
}

/** What is done stays done. */
export async function cancelRun(user: CurrentUser, id: string) {
  return db.transaction(async (tx) => {
    const run = await findRun(tx, user, id, { lock: true });
    return stopRun(tx, run);
  });
}

export async function stopRun(tx: Tx, run: Run) {
  if (run.state === "preview" || run.state === "ready") {
    await closeRun(tx, run, "cancelled");
    return "Cancelled. Nothing was changed.";
  }
  if (run.state !== "running") return "It is over already.";
  await tx.update(r).set({ cancelAsked: true }).where(eq(r.id, run.id));
  const rows = await tx.select().from(c).where(and(eq(c.runId, run.id), eq(c.state, "running"))).orderBy(asc(c.id)).for("update");
  // Those that nobody began with are over at once. The others say how far they came.
  const began = (row: Cleanup) => (row.leaseUntil && row.leaseUntil > new Date()) || row.progress.some((p) => p.messages || p.doing);
  const [stop, close] = [rows.filter(began), rows.filter((x) => !began(x))];
  if (stop.length) await tx.update(c).set({ cancelAsked: true }).where(inArray(c.id, stop.map((x) => x.id)));
  for (const row of close) await tx.update(c).set({ state: "cancelled", finishedAt: new Date(), ...wiped(row.found) }).where(eq(c.id, row.id));
  return "Stopping after the messages it is working on.";
}

/* ---------- Copies ---------- */

/** Before the download, which is a plain link. */
export async function chooseCopies(user: CurrentUser, id: string, off: string[], confirm: { confirmed: boolean }) {
  const list = offInput.parse(off);
  await db.transaction(async (tx) => {
    const run = await findRun(tx, user, id, { lock: true });
    need(confirm);
    assertOurs(user, run);
    if (copying(run)) throw new UserError("They are being downloaded already.");
    await tx.update(r).set({ off: list }).where(eq(r.id, id));
  });
}

/** What is in the copy. Marks the download as running. */
export async function takeCopies(user: CurrentUser, id: string, confirm: { confirmed: boolean }) {
  return db.transaction(async (tx) => {
    const run = await findRun(tx, user, id, { lock: true });
    need(confirm);
    assertOurs(user, run);
    if (copying(run)) throw new UserError("They are being downloaded already.");
    const rows = await tx.select().from(c).where(and(eq(c.runId, id), eq(c.state, "ready"))).orderBy(asc(c.createdAt), asc(c.id));
    const wanted = rows.filter((x) => !run.off.includes(x.id) && x.found?.folders.length);
    const boxes = wanted.length ? await mailboxesOf(tx, user, { kind: "mailboxes", ids: wanted.map((x) => x.mailboxId) }, false) : [];
    const list = wanted.flatMap((row) => {
      const f = boxes.find((x) => x.box.id === row.mailboxId);
      return f && !f.why && row.server === serverKey(f.box) ? [{ row, box: f.box }] : [];
    });
    if (!list.length) throw new UserError("There is nothing to download.");
    // A copy that lacks something without a word is worse than none.
    if (list.length < wanted.length) throw new UserError("Some of these mailboxes were changed since the preview. Make a new one.");
    await tx.update(r).set({ copyState: "running", copyAt: new Date() }).where(eq(r.id, id));
    return { run, list };
  });
}

/* ---------- For the page ---------- */

export function runRow(row: Cleanup, box: { address: string; siteId: string; site: string }): RunRow {
  const folders = (row.found?.folders ?? []).map((f) => ({ name: f.name, role: f.role, messages: f.messages, bytes: f.bytes, oldest: f.oldest }));
  const done = (row.found?.folders ?? []).flatMap((f) => {
    const p = row.progress.find((x) => x.path === f.path);
    return p ? [{ role: f.role, name: f.name, ...p }] : [];
  });
  return {
    id: row.id, mailboxId: row.mailboxId, ...box, state: row.state, begun: row.mode !== null, folders,
    messages: folders.reduce((n, f) => n + f.messages, 0), bytes: folders.reduce((n, f) => n + f.bytes, 0), oldest: folders.flatMap((f) => f.oldest ?? []).sort()[0] ?? null,
    done: { next: done.reduce((n, p) => n + p.next, 0), messages: done.reduce((n, p) => n + p.messages, 0), bytes: done.reduce((n, p) => n + p.bytes, 0), freed: row.mode ? bytesFreed(done, row.mode) : 0 },
    usedMb: row.usedMb, limitMb: row.limitMb, usedAfterMb: row.usedAfterMb, hasTrash: !!row.found?.trash, more: !!row.found?.more,
    notes: [...(row.found?.notes ?? []), ...done.flatMap((p) => (p.error ? [`${p.name}: ${p.error}`] : []))],
    waiting: row.state === "running" && row.tries > 0, error: row.error,
  };
}

export async function rowsOf(ex: Executor, runIds: string[]) {
  if (!runIds.length) return [];
  const rows = await ex.select({ row: c, address: m.address, siteId: m.siteId, site: sites.name }).from(c).innerJoin(m, eq(m.id, c.mailboxId)).innerJoin(sites, eq(sites.id, m.siteId)).where(inArray(c.runId, runIds)).orderBy(asc(sites.name), asc(m.address));
  return rows.map(({ row, ...box }) => ({ runId: row.runId!, ...runRow(row, box) }));
}

function view(user: CurrentUser, run: Run, who: string, all: RunRow[]): RunView {
  const state = run.state === "ready" && !isReady(run) ? "expired" : run.state;
  // Once the look is over, these take no part in it any more.
  const out = state === "preview" ? [] : all.filter((x) => !x.begun && x.error);
  const skipped = [...run.skipped, ...out.map((x) => ({ mailboxId: x.mailboxId, address: x.address, siteId: x.siteId, site: x.site, why: x.error ?? "It didn't work." }))];
  return {
    id: run.id, state, mode: run.mode, dry: run.dry, what: run.what, who: run.policyName ?? who, mine: run.createdBy === user.id && !run.policyName,
    rows: all.filter((x) => !out.includes(x)), skipped, summary: run.summary, copy: run.copyState === "running" && !copying(run) ? "failed" : run.copyState,
    stopping: run.cancelAsked, error: run.error, at: run.createdAt.toISOString(), finishedAt: run.finishedAt?.toISOString() ?? null,
  };
}

export async function getRun(user: CurrentUser, id: string): Promise<RunView> {
  const run = await findRun(db, user, id);
  const [by] = await db.select({ who: WHO }).from(users).where(eq(users.id, run.createdBy));
  return view(user, run, by!.who, await rowsOf(db, [id]));
}

/** The one of this person that is open. For a site only when it is about that site alone. */
export async function openRun(user: CurrentUser, siteId?: string): Promise<string | null> {
  const open = await db.select({ id: r.id, scope: r.scope }).from(r).where(and(eq(r.workspaceId, user.workspace.id), eq(r.createdBy, user.id), isNull(r.policyName), or(inArray(r.state, ["preview", "running"]), and(eq(r.state, "ready"), gt(r.expiresAt, new Date()))))).orderBy(desc(r.createdAt));
  const ofSite = (s: Scope) => (s.kind === "sites" && s.ids.length === 1 ? s.ids[0] : undefined);
  return open.find((x) => ofSite(x.scope) === siteId)?.id ?? null;
}

/** What the policies did last. */
export async function policyRuns(user: CurrentUser, limit = 15): Promise<RunView[]> {
  if (!canEverywhere(user, "vault.cleanup")) throw new ForbiddenError();
  const runs = await db.select().from(r).where(and(eq(r.workspaceId, user.workspace.id), isNotNull(r.policyName))).orderBy(desc(r.createdAt)).limit(limit);
  const rows = await rowsOf(db, runs.map((x) => x.id));
  return runs.map((run) => view(user, run, "", rows.filter((x) => x.runId === run.id)));
}
