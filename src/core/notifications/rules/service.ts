import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { z } from "zod";
import { diff, logUserAction } from "@/core/activity/service";
import { db, type Tx } from "@/core/db/client";
import { UserError } from "@/core/errors";
import { authorize, type CurrentUser } from "@/core/permissions/can";
import { roles } from "@/core/permissions/schema";
import { peopleWho } from "@/core/recipients/people";
import { resolveRecipients } from "@/core/recipients/resolve";
import { rolesOf, standInFor } from "@/core/recipients/stand-in";
import { isPersonal, targetSchema, type Target } from "@/core/recipients/targets";
import { getCoreSettings, updateWorkspaceSettings } from "@/core/settings/service";
import { sites } from "@/core/sites/schema";
import { teams } from "@/core/teams/schema";
import { users, workspaceMembers } from "@/core/users/schema";
import { optionalUuid, uuid } from "@/core/validation";
import { getModule, kindDefs } from "@/registry";
import { canMute, CATEGORY_LABELS, CHANNELS, NEWS_CATEGORIES, SEVERITIES, TICKET_TYPES, TYPE_LABELS, type Channel, type NewsCategory } from "../categories";
import { builtinRoles, DEFAULT_RULES, defaultValues, differs, RULE_RESET } from "./defaults";
import { ruleName } from "./route";
import { notificationMutes, notificationRuleOverrides, notificationRules } from "../schema";

const MANAGE = "core.settings.manage";

/** Kinds of news of the modules that are on. */
export function catalog(user: Pick<CurrentUser, "enabledModules">) {
  return [...kindDefs].flatMap(([key, k]) => (k.module === "core" || user.enabledModules.has(k.module) ? [{ key, category: k.category, label: k.label }] : []));
}
export const usedCategories = (user: Pick<CurrentUser, "enabledModules">) => NEWS_CATEGORIES.filter((c) => catalog(user).some((k) => k.category === c));

export async function listRules(user: CurrentUser) {
  authorize(user, MANAGE);
  const [rules, overrides, settings, roleIds, everyRole] = await Promise.all([
    db.select().from(notificationRules).where(eq(notificationRules.workspaceId, user.workspace.id)).orderBy(asc(notificationRules.createdAt), asc(notificationRules.key)),
    db
      .select({ id: notificationRuleOverrides.id, category: notificationRuleOverrides.category, targets: notificationRuleOverrides.targets, site: { id: sites.id, name: sites.name, domain: sites.domain } })
      .from(notificationRuleOverrides)
      .innerJoin(sites, eq(sites.id, notificationRuleOverrides.siteId))
      .where(eq(notificationRuleOverrides.workspaceId, user.workspace.id))
      .orderBy(asc(sites.name)),
    getCoreSettings(db, user.workspace.id),
    builtinRoles(db, user.workspace.id),
    rolesOf(db, user.workspace.id),
  ]);
  return {
    kinds: catalog(user),
    rules: rules.map((r) => ({
      id: r.id, fixed: r.key !== null, /** Someone changed a rule that is there from the start. */ changed: differs(r, roleIds), name: r.name, category: r.category, kinds: r.kinds, ticketTypes: r.ticketTypes ?? [], minSeverity: r.minSeverity, maxDays: r.maxDays, targets: r.targets, channels: r.channels,
      siteScope: r.siteScope, siteIds: r.siteIds, enabled: r.enabled, escalateMinutes: r.escalateMinutes, escalateTargets: r.escalateTargets,
    })),
    overrides,
    /** Roles in the rules that nobody has, and who hears about it in their place. */
    empty: everyRole.flatMap((role) => {
      const used = [...rules.filter((r) => r.enabled).flatMap((r) => [...r.targets, ...(r.escalateMinutes ? r.escalateTargets : [])]), ...overrides.flatMap((o) => o.targets)].some((t) => t.type === "role" && t.id === role.id);
      const instead = used && standInFor(everyRole, role.id);
      return instead ? [{ role: role.name, instead: instead.name }] : [];
    }),
    quiet: { from: settings.quietFrom, to: settings.quietTo },
  };
}
export type RuleView = Awaited<ReturnType<typeof listRules>>["rules"][number];
export type OverrideView = Awaited<ReturnType<typeof listRules>>["overrides"][number];
export type Kind = ReturnType<typeof catalog>[number];

/** Everyone and everything a rule can point at. */
export async function ruleOptions(user: CurrentUser) {
  authorize(user, MANAGE);
  const ws = user.workspace.id;
  const [teamList, roleList, people, siteList] = await Promise.all([
    db.select({ id: teams.id, name: teams.name, icon: teams.icon, color: teams.color }).from(teams).where(eq(teams.workspaceId, ws)).orderBy(asc(teams.name)),
    db.select({ id: roles.id, name: roles.name }).from(roles).where(eq(roles.workspaceId, ws)).orderBy(desc(roles.isOwner), asc(roles.name)),
    db
      .select({ id: users.id, name: users.name, email: users.email })
      .from(workspaceMembers)
      .innerJoin(users, eq(users.id, workspaceMembers.userId))
      .where(and(eq(workspaceMembers.workspaceId, ws), eq(workspaceMembers.status, "active"), isNull(users.disabledAt)))
      .orderBy(asc(users.name), asc(users.email)),
    db.select({ id: sites.id, name: sites.name, domain: sites.domain }).from(sites).where(and(eq(sites.workspaceId, ws), isNull(sites.archivedAt))).orderBy(asc(sites.name)),
  ]);
  return { teams: teamList, roles: roleList, people: people.map((p) => ({ ...p, name: p.name || p.email })), sites: siteList };
}
export type RuleOptions = Awaited<ReturnType<typeof ruleOptions>>;

/** What someone needs to see news of this kind. */
function permissionFor(category: NewsCategory) {
  for (const [key, k] of kindDefs) {
    if (k.category !== category) continue;
    const def = Object.values(getModule(k.module)!.events).find((e) => (typeof e.kind === "string" ? e.kind === key : e.kind));
    if (def) return def.readPermission;
  }
  return "core.sites.read";
}

const previewInput = z.object({ category: z.enum(NEWS_CATEGORIES), targets: z.array(targetSchema).max(100), siteId: optionalUuid });

/** Who would hear about it, from the same code that sends it. Without a site, people who only see some sites are left out. */
export async function previewRecipients(user: CurrentUser, input: z.input<typeof previewInput>) {
  authorize(user, MANAGE);
  const { category, targets, siteId } = previewInput.parse(input);
  const permission = category === "tickets" ? "tickets.read" : permissionFor(category);
  const ctx = { workspaceId: user.workspace.id, siteId, permission };
  const [found, all] = await Promise.all([resolveRecipients(db, targets, ctx), peopleWho(db, ctx.workspaceId, permission, siteId)]);
  const teamIds = targets.flatMap((t) => (t.type === "team" ? t.id : []));
  const limited = !siteId && teamIds.length ? await db.select({ id: teams.id }).from(teams).where(and(eq(teams.workspaceId, ctx.workspaceId), inArray(teams.id, teamIds), eq(teams.siteScope, "sites"))) : [];
  // Addresses on the alert list that belong to nobody here.
  const others = found.emails.filter((e) => !all.some((p) => p.email.toLowerCase() === e));
  return {
    people: [...found.people.map((p) => p.name), ...others],
    groups: found.chats.length + found.teams.filter((t) => t.telegramChatId).length,
    /** Different for each site or ticket, so they can't be counted here. */
    depends: limited.length > 0 || targets.some((t) => isPersonal(t) || t.type === "alert_fallback" || (t.type === "site_responsible" && !siteId)),
  };
}

const minutes = z.preprocess((v) => (v === "" || v === undefined || v === null ? null : v), z.coerce.number().int().min(1).max(10_080).nullable());
const days = z.preprocess((v) => (v === "" || v === undefined || v === null ? null : v), z.coerce.number().int().min(1).max(365).nullable());
const targetList = z.array(targetSchema).max(100).transform((list) => [...new Map(list.map((t) => [JSON.stringify(t), t])).values()]);

export const ruleInput = z
  .object({
    name: z.string().trim().max(80).default(""),
    category: z.enum(NEWS_CATEGORIES),
    kinds: z.array(z.string()).max(100).default([]),
    ticketTypes: z.array(z.enum(TICKET_TYPES)).default([]),
    minSeverity: z.enum(SEVERITIES).default("info"),
    maxDays: days,
    targets: targetList,
    channels: z.array(z.enum(CHANNELS)).transform((c) => CHANNELS.filter((x) => c.includes(x))),
    siteScope: z.enum(["all", "sites"]).default("all"),
    siteIds: z.array(uuid).max(2000).default([]),
    enabled: z.boolean().default(true),
    escalateMinutes: minutes,
    escalateTargets: targetList.default([]),
  })
  .refine((r) => r.siteScope === "all" || r.siteIds.length > 0, "Choose at least one site, or all sites.")
  .refine((r) => r.escalateMinutes === null || r.escalateTargets.length > 0, "Choose who hears about it when nobody is on it.");

/** Names for the activity log, and proof that all of them are of this workspace. */
async function describe(tx: Tx, workspaceId: string, targets: Target[]) {
  const ids = (type: Target["type"]) => targets.flatMap((t) => (t.type === type && "id" in t ? [t.id] : []));
  const [t, r, u] = [ids("team"), ids("role"), ids("user")];
  const known = [
    ...(t.length ? await tx.select({ id: teams.id, name: teams.name }).from(teams).where(and(eq(teams.workspaceId, workspaceId), inArray(teams.id, t))) : []),
    ...(r.length ? await tx.select({ id: roles.id, name: roles.name }).from(roles).where(and(eq(roles.workspaceId, workspaceId), inArray(roles.id, r))) : []),
    ...(u.length ? await tx.select({ id: users.id, name: users.email }).from(workspaceMembers).innerJoin(users, eq(users.id, workspaceMembers.userId)).where(and(eq(workspaceMembers.workspaceId, workspaceId), inArray(users.id, u))) : []),
  ];
  return targets.map((x) => {
    if (!("id" in x)) return `${x.type.replace(/_/g, " ")}${"responsibility" in x && x.responsibility ? ` (${x.responsibility})` : ""}`;
    return known.find((k) => k.id === x.id)?.name ?? null;
  });
}
/** Something that was deleted since is dropped, but nothing of another workspace gets in. */
async function checked(tx: Tx, workspaceId: string, targets: Target[]) {
  const names = await describe(tx, workspaceId, targets);
  return { targets: targets.filter((_, i) => names[i] !== null), names: names.filter((n) => n !== null) };
}

async function findRule(tx: Tx, user: CurrentUser, id: string) {
  const [rule] = await tx.select().from(notificationRules).where(and(eq(notificationRules.id, id), eq(notificationRules.workspaceId, user.workspace.id))).for("update");
  if (!rule) throw new UserError("Rule not found.");
  return rule;
}

/** Adds a rule, or changes it when `id` is given. */
export async function saveRule(user: CurrentUser, id: string | null, input: z.input<typeof ruleInput>) {
  authorize(user, MANAGE);
  const { siteIds, ...data } = ruleInput.parse(input);
  const ws = user.workspace.id;
  await db.transaction(async (tx) => {
    const before = id ? await findRule(tx, user, id) : null;
    // A rule keeps its category, or the kinds in it would mean nothing.
    const category = before?.category ?? data.category;
    const kinds = data.kinds.filter((k) => kindDefs.get(k)?.category === category);
    if (data.kinds.length && !kinds.length) throw new UserError("Choose what this rule is about.");
    const [to, more] = [await checked(tx, ws, data.targets), await checked(tx, ws, data.escalateMinutes ? data.escalateTargets : [])];
    const own = data.siteScope === "sites" ? (await tx.select({ id: sites.id }).from(sites).where(and(eq(sites.workspaceId, ws), inArray(sites.id, siteIds)))).map((s) => s.id) : [];
    if (data.siteScope === "sites" && !own.length) throw new UserError("Site not found.");
    const types = TICKET_TYPES.filter((t) => data.ticketTypes.includes(t));
    const ticketTypes = category === "tickets" && types.length && types.length < TICKET_TYPES.length ? types : null;
    const values = { ...data, category, kinds, ticketTypes, name: before?.key ? before.name : data.name, targets: to.targets, escalateTargets: more.targets, siteIds: own };
    const [rule] = before ? await tx.update(notificationRules).set(values).where(eq(notificationRules.id, before.id)).returning() : await tx.insert(notificationRules).values({ ...values, workspaceId: ws }).returning();
    const words = async (r: typeof notificationRules.$inferSelect) => ({
      about: r.kinds.map((k) => kindDefs.get(k)?.label ?? k), ticketTypes: r.ticketTypes?.map((t) => TYPE_LABELS[t]) ?? "all", severity: r.minSeverity, days: r.maxDays, to: await describe(tx, ws, r.targets), channels: r.channels, sites: r.siteScope === "all" ? "all" : r.siteIds.length,
      on: r.enabled, escalateAfter: r.escalateMinutes, escalateTo: await describe(tx, ws, r.escalateTargets),
    });
    const now = await words(rule!);
    await logUserAction(tx, user, { action: before ? "notifications.rule_update" : "notifications.rule_create", target: { type: "notification_rule", id: rule!.id, name: ruleName(rule!) }, data: before ? diff(await words(before), now) : now });
  });
}

export async function deleteRule(user: CurrentUser, id: string) {
  authorize(user, MANAGE);
  await db.transaction(async (tx) => {
    const rule = await findRule(tx, user, id);
    if (rule.key) throw new UserError("This rule can only be turned off.");
    await tx.delete(notificationRules).where(eq(notificationRules.id, id));
    await logUserAction(tx, user, { action: "notifications.rule_delete", target: { type: "notification_rule", id, name: ruleName(rule) } });
  });
}

/** Back to how a new workspace has it. */
export async function resetRule(user: CurrentUser, id: string) {
  authorize(user, MANAGE);
  await db.transaction(async (tx) => {
    const rule = await findRule(tx, user, id);
    const d = DEFAULT_RULES.find((x) => x.key === rule.key);
    if (!d) throw new UserError("This rule has no default.");
    await tx.update(notificationRules).set(defaultValues(d, await builtinRoles(tx, user.workspace.id))).where(eq(notificationRules.id, id));
    await logUserAction(tx, user, { action: RULE_RESET, target: { type: "notification_rule", id, name: ruleName(rule) } });
  });
}

/** The switches in the table. */
export async function switchRule(user: CurrentUser, id: string, change: { enabled: boolean } | { channel: Channel; on: boolean }) {
  authorize(user, MANAGE);
  await db.transaction(async (tx) => {
    const rule = await findRule(tx, user, id);
    const values = "enabled" in change ? { enabled: change.enabled } : { channels: CHANNELS.filter((c) => (c === change.channel ? change.on : rule.channels.includes(c))) };
    await tx.update(notificationRules).set(values).where(eq(notificationRules.id, id));
    await logUserAction(tx, user, { action: "notifications.rule_update", target: { type: "notification_rule", id, name: ruleName(rule) }, data: "enabled" in change ? { on: { from: rule.enabled, to: change.enabled } } : { channels: { from: rule.channels, to: values.channels } } });
  });
}

export const overrideInput = z.object({ siteId: uuid, category: z.enum(NEWS_CATEGORIES), targets: targetList.refine((t) => t.length > 0, "Choose who hears about it.") });

export async function saveOverride(user: CurrentUser, input: z.input<typeof overrideInput>) {
  authorize(user, MANAGE);
  const { siteId, category, targets } = overrideInput.parse(input);
  const ws = user.workspace.id;
  await db.transaction(async (tx) => {
    const [site] = await tx.select({ name: sites.name }).from(sites).where(and(eq(sites.id, siteId), eq(sites.workspaceId, ws)));
    if (!site) throw new UserError("Site not found.");
    const to = await checked(tx, ws, targets);
    if (!to.targets.length) throw new UserError("Choose who hears about it.");
    await tx.insert(notificationRuleOverrides).values({ workspaceId: ws, siteId, category, targets: to.targets }).onConflictDoUpdate({ target: [notificationRuleOverrides.siteId, notificationRuleOverrides.category], set: { targets: to.targets } });
    await logUserAction(tx, user, { action: "notifications.override_save", target: { type: "site", id: siteId, name: site.name }, data: { siteId, about: CATEGORY_LABELS[category].label, to: to.names } });
  });
}

export async function deleteOverride(user: CurrentUser, id: string) {
  authorize(user, MANAGE);
  await db.transaction(async (tx) => {
    const [gone] = await tx.delete(notificationRuleOverrides).where(and(eq(notificationRuleOverrides.id, id), eq(notificationRuleOverrides.workspaceId, user.workspace.id))).returning();
    if (!gone) return;
    const [site] = await tx.select({ name: sites.name }).from(sites).where(eq(sites.id, gone.siteId));
    await logUserAction(tx, user, { action: "notifications.override_delete", target: { type: "site", id: gone.siteId, name: site!.name }, data: { siteId: gone.siteId, about: CATEGORY_LABELS[gone.category].label } });
  });
}

export async function saveQuietHours(user: CurrentUser, from: string, to: string) {
  if (Boolean(from) !== Boolean(to)) throw new UserError("Choose both times, or none.");
  if (from && from === to) throw new UserError("The two times are the same.");
  await updateWorkspaceSettings(user, { name: user.workspace.name, timezone: user.workspace.timezone, settings: { quietFrom: from, quietTo: to } });
}

/** Which categories each team hears about, for the list of teams. */
export async function categoriesOfTeams(user: CurrentUser): Promise<Record<string, NewsCategory[]>> {
  const rules = await db.select({ category: notificationRules.category, targets: notificationRules.targets }).from(notificationRules).where(and(eq(notificationRules.workspaceId, user.workspace.id), eq(notificationRules.enabled, true)));
  const used = usedCategories(user);
  const of: Record<string, NewsCategory[]> = {};
  for (const c of used) for (const r of rules) if (r.category === c) for (const t of r.targets) if (t.type === "team" && !of[t.id]?.includes(c)) (of[t.id] ??= []).push(c);
  return of;
}

/* ---------- For oneself ---------- */

export async function listMutes(user: CurrentUser) {
  const rows = await db.select({ category: notificationMutes.category, channel: notificationMutes.channel }).from(notificationMutes).where(and(eq(notificationMutes.workspaceId, user.workspace.id), eq(notificationMutes.userId, user.id)));
  return usedCategories(user).map((category) => ({ category, fixed: !canMute(category), muted: rows.filter((r) => r.category === category).map((r) => r.channel) }));
}

export async function setMute(user: CurrentUser, category: NewsCategory, channel: Channel, muted: boolean) {
  if (!NEWS_CATEGORIES.includes(category) || !CHANNELS.includes(channel)) throw new UserError("Unknown category.");
  if (muted && !canMute(category)) throw new UserError("This can't be switched off.");
  const row = { workspaceId: user.workspace.id, userId: user.id, category, channel };
  await db.transaction(async (tx) => {
    if (muted) await tx.insert(notificationMutes).values(row).onConflictDoNothing();
    else await tx.delete(notificationMutes).where(and(eq(notificationMutes.workspaceId, row.workspaceId), eq(notificationMutes.userId, user.id), eq(notificationMutes.category, category), eq(notificationMutes.channel, channel)));
    await logUserAction(tx, user, { action: muted ? "account.mute" : "account.unmute", data: { about: CATEGORY_LABELS[category].label, channel } });
  });
}
