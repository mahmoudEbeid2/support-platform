import { and, desc, eq, inArray, isNotNull } from "drizzle-orm";
import { activityLog } from "@/core/activity/schema";
import type { Executor } from "@/core/db/client";
import type { Target } from "@/core/recipients/targets";
import type { Responsibility } from "@/core/sites/constants";
import type { Channel, NewsCategory, NewsSeverity } from "../categories";
import { notificationRules } from "../schema";

interface DefaultRule {
  key: string;
  category: NewsCategory;
  name: string;
  kinds?: string[];
  minSeverity?: NewsSeverity;
  maxDays?: number;
  targets: Target[];
  channels: Channel[];
}

const ALL: Channel[] = ["in_app", "email", "telegram"];
const alerts: Target[] = [{ type: "alert_list" }];
const responsible = (responsibility: Responsibility): Target => ({ type: "site_responsible", responsibility });
const technical: Target[] = [...alerts, responsible("technical")];
/** Everyone who can see the site. The alert list brings the group and the addresses without an account. */
const everyone: Target[] = [{ type: "everyone" }, ...alerts];
const DATES = ["monitoring.expiring", "monitoring.expired", "monitoring.renewed"];
const RECORDS = ["monitoring.dns_changed", "monitoring.domain_changed", "monitoring.provider_changed", "monitoring.ssl_broken"];
const BROKEN_LINKS = ["links.stopped_opening", "links.staging_down"];
const PERSONAL_TICKET = ["tickets.assigned", "tickets.reply", "tickets.turn", "tickets.mention", "tickets.due", "tickets.overdue"];

/**
 * What every workspace starts with: any problem goes to the alert list and to whoever looks after
 * that site, and everything that expires to everyone who sees the site.
 */
const NEWS_RULES: DefaultRule[] = [
  { key: "uptime", category: "uptime", name: "", targets: technical, channels: ALL },
  { key: "speed", category: "speed", name: "", targets: technical, channels: ALL },
  { key: "renewals", category: "renewals", name: "Everything that expires", kinds: DATES, targets: everyone, channels: ALL },
  { key: "renewals.records", category: "renewals", name: "DNS, registrar and certificates", kinds: RECORDS, targets: [...technical, responsible("renewals")], channels: ALL },
  { key: "content", category: "content", name: "", targets: technical, channels: ALL },
  { key: "design", category: "design", name: "Everyone who sees the site", kinds: ["links.new_version", "links.review_requested", "links.review_done", "links.archived", "links.page_status"], targets: [{ type: "everyone" }], channels: ["in_app"] },
  { key: "design.review", category: "design", name: "Whoever looks after the design", kinds: ["links.review_requested", "links.review_done"], targets: [responsible("design")], channels: ["email"] },
  { key: "design.broken", category: "design", name: "Links and staging sites that stopped opening", kinds: BROKEN_LINKS, targets: [...technical, responsible("design")], channels: ALL },
  { key: "email", category: "email", name: "", targets: technical, channels: ALL },
  { key: "tickets", category: "tickets", name: "People on the ticket", kinds: [...PERSONAL_TICKET, "tickets.status"], targets: [{ type: "ticket_assignee" }, { type: "ticket_watchers" }, { type: "mentioned_user" }], channels: ["in_app"] },
  { key: "tickets.turn", category: "tickets", name: "Whoever has to act", kinds: PERSONAL_TICKET, targets: [{ type: "ticket_turn" }, { type: "mentioned_user" }], channels: ["email"] },
  { key: "tickets.created", category: "tickets", name: "New ticket", kinds: ["tickets.created"], targets: [{ type: "site_responsible" }, { type: "ticket_assignee" }, { type: "alert_fallback" }], channels: ["in_app", "email", "push"] },
  { key: "tickets.created_urgent", category: "tickets", name: "Urgent ticket", kinds: ["tickets.created", "tickets.raised"], minSeverity: "critical", targets: [{ type: "site_responsible" }, { type: "ticket_assignee" }, ...alerts], channels: ["in_app", "email", "telegram", "push"] },
  { key: "tickets.requester", category: "tickets", name: "Whoever asked for it", kinds: ["tickets.reply", "tickets.status"], targets: [{ type: "ticket_requester" }], channels: ["email"] },
  { key: "tickets.urgent", category: "tickets", name: "Urgent tickets of the monitor", kinds: ["tickets.urgent"], targets: alerts, channels: ["telegram"] },
  { key: "tickets.work", category: "tickets", name: "Work log reminders", kinds: ["worklog.overdue"], targets: alerts, channels: ["in_app", "email"] },
  { key: "chat", category: "chat", name: "Whoever is mentioned", kinds: ["chat.mention"], targets: [{ type: "mentioned_user" }], channels: ["in_app", "email"] },
  { key: "vault", category: "vault", name: "", targets: [{ type: "owners" }], channels: ALL },
  { key: "system", category: "system", name: "", targets: technical, channels: ALL },
];

/** On phones and other devices: what is critical, what is about to expire, and what waits for this person. Rules of their own, so they can be changed apart. */
const PUSH_RULES: DefaultRule[] = [
  ...(["uptime", "speed", "content", "email", "vault", "system"] as const).map((category): DefaultRule => ({
    key: `${category}.push`, category, name: "Critical, on their devices", minSeverity: "critical", targets: category === "vault" ? [{ type: "owners" }] : technical, channels: ["push"],
  })),
  { key: "renewals.push", category: "renewals", name: "Expires in 7 days or less, on their devices", kinds: ["monitoring.expiring", "monitoring.expired"], maxDays: 7, targets: everyone, channels: ["push"] },
  { key: "renewals.records_push", category: "renewals", name: "Critical, on their devices", kinds: RECORDS, minSeverity: "critical", targets: [...technical, responsible("renewals")], channels: ["push"] },
  { key: "design.push", category: "design", name: "Critical, on their devices", kinds: BROKEN_LINKS, minSeverity: "critical", targets: [...technical, responsible("design")], channels: ["push"] },
  { key: "tickets.push", category: "tickets", name: "Assigned to them or mentioned, on their devices", kinds: PERSONAL_TICKET, targets: [{ type: "ticket_assignee" }, { type: "mentioned_user" }], channels: ["push"] },
  { key: "chat.push", category: "chat", name: "Whoever is mentioned, on their devices", kinds: ["chat.mention"], targets: [{ type: "mentioned_user" }], channels: ["push"] },
];
export const DEFAULT_RULES = [...NEWS_RULES, ...PUSH_RULES];

/** For tickets that people open. What the monitor opens has an alert of its own, which told them already. */
export const FROM_PEOPLE = ["tickets.created", "tickets.created_urgent"];

type Rule = typeof notificationRules.$inferSelect;
/** Everything a person can change on a rule that is there from the start. */
export const defaultValues = (d: DefaultRule) => ({
  name: d.name, kinds: d.kinds ?? [], minSeverity: d.minSeverity ?? ("info" as const), maxDays: d.maxDays ?? null, targets: d.targets, channels: d.channels,
  siteScope: "all" as const, siteIds: [] as string[], enabled: true, escalateMinutes: null, escalateTargets: [] as Target[],
});
const sorted = (v: unknown): string => JSON.stringify(Array.isArray(v) ? v.map((x) => (x && typeof x === "object" ? JSON.stringify(Object.entries(x).sort()) : String(x))).sort() : v);
/** The name is ours, so it doesn't count. */
export function differs(rule: Rule) {
  const d = DEFAULT_RULES.find((x) => x.key === rule.key);
  if (!d) return false;
  const { name: _, ...values } = defaultValues(d);
  return Object.entries(values).some(([k, v]) => sorted(rule[k as keyof Rule]) !== sorted(v));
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
  await ex.insert(notificationRules).values(DEFAULT_RULES.map((d) => ({ ...defaultValues(d), key: d.key, category: d.category, workspaceId }))).onConflictDoNothing();
  const edited = await editedRules(ex, workspaceId);
  for (const rule of await ex.select().from(notificationRules).where(and(eq(notificationRules.workspaceId, workspaceId), isNotNull(notificationRules.key)))) {
    const d = DEFAULT_RULES.find((x) => x.key === rule.key);
    if (!d) continue;
    if (!edited.has(rule.id) && differs(rule)) await ex.update(notificationRules).set(defaultValues(d)).where(eq(notificationRules.id, rule.id));
    else if (rule.name !== d.name) await ex.update(notificationRules).set({ name: d.name }).where(eq(notificationRules.id, rule.id));
  }
}
