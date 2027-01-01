import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { logUserAction } from "@/core/activity/service";
import { db, type Executor, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { nextRun } from "@/core/jobs/cron";
import { authorizeEverywhere, type CurrentUser } from "@/core/permissions/can";
import { sites } from "@/core/sites/schema";
import { users } from "@/core/users/schema";
import { cleanupPolicies, cleanupRuns, mailboxCleanups, siteMailboxes } from "../schema";
import { beyondTrash, EVERY, problemOf, scheduleText, type PolicyInput, type Schedule, type Scope } from "./many";
import { runRow, scopeInput, stopRun } from "./runs";
import { manyRulesInput, need, WHO } from "./service";
import { rulesText, type CleanupMode } from "./words";

const p = cleanupPolicies;
const r = cleanupRuns;
const c = mailboxCleanups;
export type Policy = typeof cleanupPolicies.$inferSelect;

/** What a policy does with the messages. Outside the spam and the trash it can only move them, so there is nothing to choose. */
export const POLICY_MODE = "trash" satisfies CleanupMode;

const input = z.object({
  name: z.string().trim().min(1, "Give it a name.").max(80),
  enabled: z.boolean(), dryRun: z.boolean(), scope: scopeInput,
  rules: manyRulesInput.refine((x) => !x.before, "A policy comes back, so choose an age and not a date."),
  every: z.enum(EVERY), weekday: z.number().int().min(0).max(6), monthday: z.number().int().min(1).max(28),
  at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Choose a time."),
});

/** In the time zone of the workspace. */
export function nextTime(s: Schedule, timezone: string, now = new Date()): Date {
  const [hour, minute] = s.at.split(":").map(Number);
  // A month and a bit, for the day of the month.
  return nextRun(`${minute} ${hour} ${s.every === "monthly" ? s.monthday : "*"} * ${s.every === "weekly" ? s.weekday : "*"}`, timezone, now, 33)!;
}

async function findPolicy(tx: Tx, user: CurrentUser, id: string) {
  const [row] = z.uuid().safeParse(id).success ? await tx.select().from(p).where(and(eq(p.id, id), eq(p.workspaceId, user.workspace.id))).for("update") : [];
  if (!row) throw new UserError("Policy not found.");
  return row;
}

/** What it is doing right now stops too. */
async function stopPolicy(tx: Tx, policyId: string) {
  for (const run of await tx.select().from(r).where(and(eq(r.policyId, policyId), inArray(r.state, ["preview", "running"]))).for("update")) await stopRun(tx, run);
}

/** For the activity: what was typed to search for stays out of it. */
const words = (x: Pick<Policy, "rules" | "enabled" | "dryRun" | keyof Schedule>) => ({ what: rulesText(x.rules), when: scheduleText(x), on: x.enabled, onlyLooks: x.dryRun });
const key = (v: unknown) => JSON.stringify(v, (_, x: unknown) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : 1))) : x));

/** A new one, or one with other rules, looks once before it does anything. */
export async function savePolicy(user: CurrentUser, id: string | null, raw: PolicyInput & { mode?: CleanupMode }, confirm: { confirmed: boolean }, now = new Date()): Promise<string> {
  authorizeEverywhere(user, "vault.cleanup");
  need(confirm);
  const fields = input.parse(raw);
  // The form has no such choice, so this is someone who goes around it.
  if (raw.mode === "delete" && beyondTrash(fields.rules)) throw new UserError("A policy can't delete for good outside Spam and Trash. It moves them to Trash.");
  return db.transaction(async (tx) => {
    await assertScope(tx, user, fields.scope);
    const before = id ? await findPolicy(tx, user, id) : null;
    const same = !!before && key(before.scope) === key(fields.scope) && key(before.rules) === key(fields.rules);
    const values = { ...fields, savedBy: user.id, tried: same && before.tried, nextAt: fields.enabled ? nextTime(fields, user.workspace.timezone, now) : null };
    if (before && (!same || !fields.enabled || fields.dryRun)) await stopPolicy(tx, before.id);
    const [row] = before ? await tx.update(p).set(values).where(eq(p.id, before.id)).returning() : await tx.insert(p).values({ ...values, workspaceId: user.workspace.id }).returning();
    await logUserAction(tx, user, { action: before ? "cleanup_policy.update" : "cleanup_policy.create", target: { type: "cleanup_policy", id: row!.id, name: row!.name }, data: words(row!) });
    return row!.id;
  });
}

async function assertScope(tx: Tx, user: CurrentUser, scope: Scope) {
  if (scope.kind === "all") return;
  const [table, one] = scope.kind === "sites" ? [sites, "site"] as const : [siteMailboxes, "mailbox"] as const;
  if ((await tx.$count(table, and(eq(table.workspaceId, user.workspace.id), inArray(table.id, scope.ids)))) !== scope.ids.length) throw new UserError(`One of the chosen ${one}s isn't there any more.`);
}

export async function switchPolicy(user: CurrentUser, id: string, enabled: boolean, confirm: { confirmed: boolean }, now = new Date()) {
  authorizeEverywhere(user, "vault.cleanup");
  // Stopping it has to be easy.
  if (enabled) need(confirm);
  await db.transaction(async (tx) => {
    const row = await findPolicy(tx, user, id);
    if (row.enabled === enabled) return;
    // It may do what whoever switches it on may do.
    await tx.update(p).set({ enabled, nextAt: enabled ? nextTime(row, user.workspace.timezone, now) : null, ...(enabled && { savedBy: user.id }) }).where(eq(p.id, id));
    if (!enabled) await stopPolicy(tx, id);
    await logUserAction(tx, user, { action: enabled ? "cleanup_policy.on" : "cleanup_policy.off", target: { type: "cleanup_policy", id, name: row.name } });
  });
}

/** What it did stays in the list of runs. */
export async function deletePolicy(user: CurrentUser, id: string) {
  authorizeEverywhere(user, "vault.cleanup");
  await db.transaction(async (tx) => {
    const row = await findPolicy(tx, user, id);
    await stopPolicy(tx, id);
    await tx.delete(p).where(eq(p.id, id));
    await logUserAction(tx, user, { action: "cleanup_policy.delete", target: { type: "cleanup_policy", id, name: row.name }, data: words(row) });
  });
}

/* ---------- For the pages ---------- */

export async function listPolicies(user: CurrentUser) {
  authorizeEverywhere(user, "vault.cleanup");
  const rows = await db.select({ policy: p, who: WHO }).from(p).innerJoin(users, eq(users.id, p.savedBy)).where(eq(p.workspaceId, user.workspace.id)).orderBy(asc(p.createdAt));
  return rows.map(({ policy, who }) => ({ id: policy.id, name: policy.name, enabled: policy.enabled, dryRun: policy.dryRun, tried: policy.tried, scope: policy.scope, rules: policy.rules, every: policy.every, weekday: policy.weekday, monthday: policy.monthday, at: policy.at, nextAt: policy.nextAt, what: rulesText(policy.rules), who }));
}
export type PolicyView = Awaited<ReturnType<typeof listPolicies>>[number];

export const inScope = (s: Scope, box: { id: string; siteId: string }) => s.kind === "all" || s.ids.includes(s.kind === "sites" ? box.siteId : box.id);

export interface PolicyOfBox { id: string; name: string; when: string; onlyLooks: boolean; last: { at: string; dry: boolean; messages: number; bytes: number; freed: number; problem: string | null } | null }

/** By mailbox: the policies that reach it, and how the last time went. Ask only for mailboxes this person sees. */
export async function policiesOf(ex: Executor, user: CurrentUser, boxes: { id: string; siteId: string }[]): Promise<Record<string, PolicyOfBox[]>> {
  const list = boxes.length ? await ex.select().from(p).where(and(eq(p.workspaceId, user.workspace.id), eq(p.enabled, true))).orderBy(asc(p.createdAt)) : [];
  if (!list.length) return {};
  const over = ["done", "cancelled", "failed"] as const;
  const runs = await ex.selectDistinctOn([r.policyId], { id: r.id, policyId: r.policyId, dry: r.dry, skipped: r.skipped, at: r.finishedAt }).from(r).where(and(inArray(r.policyId, list.map((x) => x.id)), inArray(r.state, [...over]))).orderBy(r.policyId, desc(r.createdAt));
  const rows = runs.length ? await ex.select().from(c).where(and(inArray(c.runId, runs.map((x) => x.id)), inArray(c.mailboxId, boxes.map((b) => b.id)), sql`${c.finishedAt} is not null`)) : [];
  return Object.fromEntries(boxes.map((b) => [b.id, list.filter((x) => inScope(x.scope, b)).map((x): PolicyOfBox => {
    const run = runs.find((y) => y.policyId === x.id);
    const row = rows.find((y) => y.runId === run?.id && y.mailboxId === b.id);
    const out = run?.skipped.find((s) => s.mailboxId === b.id);
    const v = row && runRow(row, { address: "", siteId: b.siteId, site: "" });
    return {
      id: x.id, name: x.name, when: scheduleText(x), onlyLooks: x.dryRun || !x.tried,
      last: run?.at && (v || out) ? { at: run.at.toISOString(), dry: run.dry, messages: v ? (run.dry ? v.messages : v.done.messages) : 0, bytes: v ? (run.dry ? v.bytes : v.done.bytes) : 0, freed: v?.done.freed ?? 0, problem: out?.why ?? (v ? problemOf(v) : null) } : null,
    };
  })]));
}
