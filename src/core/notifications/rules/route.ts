import { and, eq, inArray, sql } from "drizzle-orm";
import type { Executor } from "@/core/db/client";
import type { Member } from "@/core/recipients/people";
import { resolveRecipients, type RecipientContext } from "@/core/recipients/resolve";
import { isPersonal, type Target } from "@/core/recipients/targets";
import { users } from "@/core/users/schema";
import { kindDefs } from "@/registry";
import { canMute, CATEGORY_LABELS, SEVERITIES, type Channel, type NewsCategory, type NewsSeverity, type TicketType } from "../categories";
import { forOwners, fromPeople } from "./defaults";
import { notificationMutes, notificationRuleOverrides, notificationRules } from "../schema";

export interface News extends Omit<RecipientContext, "siteId"> {
  siteId: string | null;
  /** From the catalog in the manifests: "monitoring.down". */
  kind: string;
  severity: NewsSeverity;
  /** How bad the thing was that is over now. Whoever hears about a problem also hears about its end. */
  weight?: NewsSeverity;
  /** Of dates that come closer. */
  daysLeft?: number;
  /** Of news about a ticket. */
  ticketType?: TicketType;
  /** Who did it. They know already. */
  except?: string | null;
  /** The monitor opened the ticket, and told people about the problem itself. */
  automatic?: boolean;
  /**
   * `personal`: only for the people it concerns, such as "assigned to you".
   * `general`: only for everyone else. Without it, all targets count.
   */
  only?: "personal" | "general";
}

export interface Routed {
  inApp: Member[];
  emails: string[];
  /** By address: the rule that sent it there, in words. */
  why?: Record<string, string>;
  chats: string[];
  /** The people whose devices get it. */
  pushes: string[];
  escalations: { ruleId: string; minutes: number }[];
}

type Rule = typeof notificationRules.$inferSelect;
const rank = (s: NewsSeverity) => SEVERITIES.indexOf(s);

export const ruleName = (r: { name: string; category: NewsCategory }) => [CATEGORY_LABELS[r.category].label, r.name].filter(Boolean).join(": ");

export function ruleMatches(rule: Pick<Rule, "enabled" | "category" | "kinds" | "ticketTypes" | "minSeverity" | "maxDays" | "siteScope" | "siteIds">, n: Pick<News, "kind" | "severity" | "weight" | "siteId" | "daysLeft" | "ticketType">) {
  return (
    rule.enabled &&
    rule.category === kindDefs.get(n.kind)?.category &&
    (!rule.kinds.length || rule.kinds.includes(n.kind)) &&
    (!rule.ticketTypes?.length || (n.ticketType !== undefined && rule.ticketTypes.includes(n.ticketType))) &&
    rank(n.weight ?? n.severity) >= rank(rule.minSeverity) &&
    (rule.maxDays === null || n.daysLeft === undefined || n.daysLeft <= rule.maxDays) &&
    (rule.siteScope === "all" || (n.siteId !== null && rule.siteIds.includes(n.siteId)))
  );
}

/** Turns one piece of news into who gets it where: each person once per channel, however many rules match. */
export async function routeNews(ex: Executor, n: News): Promise<Routed> {
  const category = kindDefs.get(n.kind)?.category;
  if (!category) throw new Error(`Unknown kind of news: ${n.kind}`);
  const rules = (await ex.select().from(notificationRules).where(and(eq(notificationRules.workspaceId, n.workspaceId), eq(notificationRules.category, category), eq(notificationRules.enabled, true)))).filter((r) => ruleMatches(r, n) && !(n.automatic && r.key && fromPeople(r.key)));
  if (!rules.length) return { inApp: [], emails: [], chats: [], pushes: [], escalations: [] };
  const [own] = n.siteId ? await ex.select({ targets: notificationRuleOverrides.targets }).from(notificationRuleOverrides).where(and(eq(notificationRuleOverrides.siteId, n.siteId), eq(notificationRuleOverrides.category, category))) : [];
  const reached = await deliverTo(ex, n, rules.map((r) => ({ // A site can have its own people, but the Owners hear about what is critical anyway.
    targets: r.key && forOwners(r.key) ? r.targets : (own?.targets ?? r.targets), channels: r.channels, name: ruleName(r) })));
  return { ...reached, escalations: rules.flatMap((r) => (r.escalateMinutes && r.escalateTargets.length ? [{ ruleId: r.id, minutes: r.escalateMinutes }] : [])) };
}

/** Resolves targets to people and channels, without what they muted. */
export async function deliverTo(ex: Executor, n: News, parts: { targets: Target[]; channels: Channel[]; name?: string }[]): Promise<Omit<Routed, "escalations">> {
  const inApp = new Map<string, Member>();
  // With the person it belongs to, when it is someone of ours.
  const emails = new Map<string, string | null>();
  const chats = new Map<string, string | null>();
  const personal = new Set<string>();
  const pushes = new Set<string>();
  const why: Record<string, string> = {};

  for (const { targets: all, channels, name } of parts) {
    let targets = all.filter((t) => !n.only || isPersonal(t) === (n.only === "personal"));
    if (!targets.length || !channels.length) continue;
    let found = await resolveRecipients(ex, targets, n);
    // With `general`, the people it concerns heard about it apart, so they were found.
    if (targets.some((t) => t.type === "alert_fallback") && !(n.only === "general" && all.some(isPersonal)) && !found.emails.length && !found.chats.length && !found.teams.some((t) => t.telegramChatId) && !found.people.some((p) => p.id !== n.except)) {
      targets = [{ type: "alert_list" }];
      found = await resolveRecipients(ex, targets, n);
    }
    const mail = (address: string, id: string | null) => {
      if (name) why[address] ??= name;
      if (id || !emails.has(address)) emails.set(address, id);
    };
    const isList = (i: number) => targets[i]!.type === "alert_list";
    if (channels.includes("in_app")) for (const p of found.people) inApp.set(p.id, p);
    if (channels.includes("email")) {
      for (const p of found.people) if (!p.via.every(isList)) mail(p.email.toLowerCase(), p.id);
      for (const e of found.emails) mail(e, null);
    }
    if (channels.includes("push")) for (const p of found.people) pushes.add(p.id);
    if (channels.includes("telegram")) {
      for (const c of found.chats) chats.set(c, null);
      for (const t of found.teams) if (t.telegramChatId) chats.set(t.telegramChatId, null);
      // Also when it is in a group they are in: whoever connected their own Telegram asked for it.
      for (const p of found.people) personal.add(p.id);
    }
  }
  if (personal.size) {
    const own = await ex.select({ id: users.id, chat: users.telegramChatId }).from(users).where(inArray(users.id, [...personal]));
    for (const { id, chat } of own) if (chat && !chats.has(chat)) chats.set(chat, id);
  }
  // An address on the alert list can also be a person with their own settings.
  const unknown = [...emails].filter(([, id]) => id === null).map(([e]) => e);
  if (unknown.length) {
    for (const u of await ex.select({ id: users.id, email: sql<string>`lower(${users.email})` }).from(users).where(inArray(sql`lower(${users.email})`, unknown))) emails.set(u.email, u.id);
  }

  const category = kindDefs.get(n.kind)!.category;
  const ids = [...new Set([...inApp.keys(), ...emails.values(), ...chats.values(), ...pushes])].filter((id) => id !== null);
  const muted = ids.length && canMute(category, n.severity)
    ? await ex.select({ userId: notificationMutes.userId, channel: notificationMutes.channel }).from(notificationMutes).where(and(eq(notificationMutes.workspaceId, n.workspaceId), eq(notificationMutes.category, category), inArray(notificationMutes.userId, ids)))
    : [];
  const wants = (userId: string | null, channel: Channel) => userId === null || (userId !== n.except && !muted.some((m) => m.userId === userId && m.channel === channel));
  return {
    inApp: [...inApp.values()].filter((p) => wants(p.id, "in_app")),
    emails: [...emails].filter(([, id]) => wants(id, "email")).map(([e]) => e),
    why,
    chats: [...chats].filter(([, id]) => wants(id, "telegram")).map(([c]) => c),
    pushes: [...pushes].filter((id) => wants(id, "push")),
  };
}
