import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { activityLog } from "@/core/activity/schema";
import type { Executor } from "@/core/db/client";
import type { SystemRoleKey } from "@/core/modules/types";
import { roles } from "@/core/permissions/schema";
import type { Target } from "@/core/recipients/targets";
import type { Responsibility } from "@/core/sites/constants";
import type { Channel, NewsCategory, NewsSeverity, TicketType } from "../categories";
import { notificationRules } from "../schema";

type Builtin = Exclude<SystemRoleKey, "owner" | "client">;
/** The built-in roles go by their key here, and are saved by id: a role keeps its id when someone renames it. */
type DefaultTarget = Exclude<Target, { type: "role" }> | { type: "role"; key: Builtin };

interface DefaultRule {
  key: string;
  category: NewsCategory;
  name: string;
  kinds?: string[];
  ticketTypes?: TicketType[];
  minSeverity?: NewsSeverity;
  maxDays?: number;
  targets: DefaultTarget[];
  channels: Channel[];
}

const ALL: Channel[] = ["in_app", "email", "telegram"];
const PHONE: Channel[] = [...ALL, "push"];
const role = (key: Builtin): DefaultTarget => ({ type: "role", key });
const responsible = (responsibility: Responsibility): DefaultTarget => ({ type: "site_responsible", responsibility });
const alerts: DefaultTarget = { type: "alert_list" };
const group: DefaultTarget = { type: "alert_group" };
const owners: DefaultTarget = { type: "owners" };
const team: DefaultTarget[] = [role("developer"), role("admin")];
const technical: DefaultTarget[] = [...team, responsible("technical"), group];
const design: DefaultTarget[] = [role("designer"), responsible("design")];
/** Everyone who can see the site. The alert list brings the group and the addresses without an account. */
const everyone: DefaultTarget[] = [{ type: "everyone" }, alerts];
const DATES = ["monitoring.expiring", "monitoring.expired", "monitoring.renewed"];
const RECORDS = ["monitoring.dns_changed", "monitoring.domain_changed", "monitoring.provider_changed", "monitoring.ssl_broken"];
const STAGING = ["links.staging_down"];
const PERSONAL_TICKET = ["tickets.assigned", "tickets.reply", "tickets.turn", "tickets.mention", "tickets.due", "tickets.overdue"];
const NEW_TICKET = "tickets.created";
const URGENT_TICKET = [NEW_TICKET, "tickets.raised"];

/** Who does the work of each type of ticket. `key` is empty for the ones that were there before there were types. */
const TICKETS: { key: string; name: string; types: TicketType[]; targets: DefaultTarget[] }[] = [
  { key: "", name: "technical or content", types: ["technical", "content"], targets: team },
  { key: ".design", name: "design", types: ["design"], targets: [role("designer")] },
  { key: ".domain", name: "domain", types: ["domain"], targets: [role("admin"), owners] },
  { key: ".other", name: "other", types: ["other"], targets: [role("admin")] },
];

/** What every workspace starts with: each kind of news goes to the roles that work on it, everything that expires to everyone who sees the site, and what is critical also to the Owners. */
const NEWS_RULES: DefaultRule[] = [
  { key: "uptime", category: "uptime", name: "", targets: technical, channels: ALL },
  { key: "speed", category: "speed", name: "", targets: technical, channels: ALL },
  { key: "renewals", category: "renewals", name: "Everything that expires", kinds: DATES, targets: everyone, channels: ALL },
  { key: "renewals.records", category: "renewals", name: "DNS, registrar and certificates", kinds: RECORDS, targets: technical, channels: ALL },
  { key: "content", category: "content", name: "", targets: team, channels: ["in_app", "email"] },
  { key: "design", category: "design", name: "Versions, pages and links", kinds: ["links.new_version", "links.page_status", "links.stopped_opening", "links.archived"], targets: design, channels: ["in_app", "email"] },
  { key: "design.review", category: "design", name: "Reviews", kinds: ["links.review_requested", "links.review_done"], targets: design, channels: ["in_app", "email"] },
  { key: "design.broken", category: "design", name: "Staging sites that are down", kinds: STAGING, targets: technical, channels: ALL },
  { key: "email", category: "email", name: "", targets: technical, channels: ALL },
  { key: "email.cleanup", category: "email", name: "Cleanup policies", kinds: ["vault.policy_run"], targets: [owners, role("admin")], channels: ["in_app", "email"] },
  { key: "tickets", category: "tickets", name: "People on the ticket", kinds: [...PERSONAL_TICKET, "tickets.status"], targets: [{ type: "ticket_assignee" }, { type: "ticket_watchers" }, { type: "mentioned_user" }], channels: ["in_app"] },
  { key: "tickets.turn", category: "tickets", name: "Whoever has to act", kinds: PERSONAL_TICKET, targets: [{ type: "ticket_turn" }, { type: "mentioned_user" }], channels: ["email"] },
  ...TICKETS.map((t): DefaultRule => ({ key: `tickets.created${t.key}`, category: "tickets", name: `New ticket (${t.name})`, kinds: [NEW_TICKET], ticketTypes: t.types, targets: [...t.targets, { type: "ticket_assignee" }, { type: "alert_fallback" }], channels: ["in_app", "email"] })),
  ...TICKETS.map((t): DefaultRule => ({ key: `tickets.created_urgent${t.key}`, category: "tickets", name: `Urgent ticket (${t.name})`, kinds: URGENT_TICKET, ticketTypes: t.types, minSeverity: "critical", targets: [...t.targets, { type: "ticket_assignee" }, group], channels: PHONE })),
  { key: "tickets.requester", category: "tickets", name: "Whoever asked for it", kinds: ["tickets.reply", "tickets.status"], targets: [{ type: "ticket_requester" }], channels: ["email"] },
  { key: "tickets.urgent", category: "tickets", name: "Urgent tickets of the monitor", kinds: ["tickets.urgent"], targets: [alerts], channels: ["telegram"] },
  { key: "tickets.work", category: "tickets", name: "Work log reminders", kinds: ["worklog.overdue"], targets: [alerts], channels: ["in_app", "email"] },
  { key: "chat", category: "chat", name: "Whoever is mentioned", kinds: ["chat.mention"], targets: [{ type: "mentioned_user" }], channels: ["in_app", "email"] },
  { key: "vault", category: "vault", name: "", targets: [owners], channels: ALL },
  { key: "system", category: "system", name: "", targets: technical, channels: ALL },
];

/** On phones and other devices: what is critical, what is about to expire, and what waits for this person. Rules of their own, so they can be changed apart. */
const PUSH_RULES: DefaultRule[] = [
  ...(["uptime", "speed", "email", "vault", "system"] as const).map((category): DefaultRule => ({
    key: `${category}.push`, category, name: "Critical, on their devices", minSeverity: "critical", targets: category === "vault" ? [owners] : technical, channels: ["push"],
  })),
  // It was on their devices before.
  { key: "content.push", category: "content", name: "Critical, on Telegram", minSeverity: "critical", targets: [...team, group], channels: ["telegram"] },
  { key: "renewals.push", category: "renewals", name: "Expires in 7 days or less, on their devices", kinds: ["monitoring.expiring", "monitoring.expired"], maxDays: 7, targets: everyone, channels: ["push"] },
  { key: "renewals.records_push", category: "renewals", name: "Critical, on their devices", kinds: RECORDS, minSeverity: "critical", targets: technical, channels: ["push"] },
  { key: "design.push", category: "design", name: "Critical, on their devices", kinds: STAGING, minSeverity: "critical", targets: technical, channels: ["push"] },
  { key: "tickets.push", category: "tickets", name: "Assigned to them or mentioned, on their devices", kinds: PERSONAL_TICKET, targets: [{ type: "ticket_assignee" }, { type: "mentioned_user" }], channels: ["push"] },
  { key: "chat.push", category: "chat", name: "Whoever is mentioned, on their devices", kinds: ["chat.mention"], targets: [{ type: "mentioned_user" }], channels: ["push"] },
];

/** Whatever is critical, whoever else hears about it. What expires is for everyone already, and the vault is theirs. */
const OWNER_RULES: DefaultRule[] = (["uptime", "speed", "renewals", "content", "design", "email", "tickets", "system"] as const).map((category) => ({
  key: `${category}.owners`, category, name: "Critical, for the Owners", kinds: category === "renewals" ? RECORDS : category === "tickets" ? URGENT_TICKET : undefined, minSeverity: "critical", targets: [owners, alerts], channels: PHONE,
}));
export const forOwners = (key: string) => key.endsWith(".owners");
export const DEFAULT_RULES = [...NEWS_RULES, ...PUSH_RULES, ...OWNER_RULES];

/** For tickets that people open. What the monitor opens has an alert of its own, which told them already. */
export const fromPeople = (key: string) => key.startsWith("tickets.created") || key === "tickets.owners";

type Rule = typeof notificationRules.$inferSelect;
export type RoleIds = Partial<Record<string, string>>;
export async function builtinRoles(ex: Executor, workspaceId: string): Promise<RoleIds> {
  const found = await ex.select({ id: roles.id, key: roles.systemKey }).from(roles).where(and(eq(roles.workspaceId, workspaceId), isNotNull(roles.systemKey)));
  return Object.fromEntries(found.map((f) => [f.key!, f.id]));
}
/** Everything a person can change on a rule that is there from the start. */
export const defaultValues = (d: DefaultRule, roleIds: RoleIds) => ({
  name: d.name, kinds: d.kinds ?? [], ticketTypes: d.ticketTypes ?? null, minSeverity: d.minSeverity ?? ("info" as const), maxDays: d.maxDays ?? null,
  targets: d.targets.flatMap((t): Target[] => (t.type !== "role" ? [t] : roleIds[t.key] ? [{ type: "role", id: roleIds[t.key]! }] : [])), channels: d.channels,
  siteScope: "all" as const, siteIds: [] as string[], enabled: true, escalateMinutes: null, escalateTargets: [] as Target[],
});
const sorted = (v: unknown): string => JSON.stringify(Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? JSON.stringify(Object.entries(x).sort()) : String(x))).sort() : v);
/** The name is ours, so it doesn't count. */
export function differs(rule: Rule, roleIds: RoleIds) {
  const d = DEFAULT_RULES.find((x) => x.key === rule.key);
  if (!d) return false;
  return Object.entries(defaultValues(d, roleIds)).some(([k, v]) => k !== "name" && sorted(rule[k as keyof Rule]) !== sorted(v));
}

export const RULE_UPDATE = "notifications.rule_update";
export const RULE_RESET = "notifications.rule_reset";

/** The rules someone changed since they were last the default. The activity log knows, also about what an older release did. */
async function editedRules(ex: Executor, workspaceId: string) {
  const last = await ex
    .selectDistinctOn([activityLog.targetId], { id: activityLog.targetId, action: activityLog.action })
    .from(activityLog)
    .where(and(eq(activityLog.workspaceId, workspaceId), eq(activityLog.targetType, "notification_rule"), inArray(activityLog.action, [RULE_UPDATE, RULE_RESET])))
    .orderBy(activityLog.targetId, desc(activityLog.createdAt));
  return new Set(last.filter((l) => l.action === RULE_UPDATE).map((l) => l.id));
}

/** Adds the default rules a workspace doesn't have yet, and brings the ones nobody touched up to date. What someone changed stays. */
export async function syncRules(ex: Executor, workspaceId: string) {
  const roleIds = await builtinRoles(ex, workspaceId);
  await ex.insert(notificationRules).values(DEFAULT_RULES.map((d) => ({ ...defaultValues(d, roleIds), key: d.key, category: d.category, workspaceId }))).onConflictDoNothing();
  const edited = await editedRules(ex, workspaceId);
  for (const rule of await ex.select().from(notificationRules).where(and(eq(notificationRules.workspaceId, workspaceId), isNotNull(notificationRules.key)))) {
    const d = DEFAULT_RULES.find((x) => x.key === rule.key);
    // Its name too: the new one can say something that isn't so in their version.
    if (!d || edited.has(rule.id)) continue;
    if (differs(rule, roleIds)) await ex.update(notificationRules).set(defaultValues(d, roleIds)).where(eq(notificationRules.id, rule.id));
    else if (rule.name !== d.name) await ex.update(notificationRules).set({ name: d.name }).where(eq(notificationRules.id, rule.id));
  }
}
