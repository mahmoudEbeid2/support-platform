import type { Executor } from "@/core/db/client";
import type { Target } from "@/core/recipients/targets";
import type { Channel, NewsCategory } from "../categories";
import { notificationRules } from "../schema";

interface DefaultRule {
  key: string;
  category: NewsCategory;
  name: string;
  kinds?: string[];
  targets: Target[];
  channels: Channel[];
}

const ALL: Channel[] = ["in_app", "email", "telegram"];
const alerts: Target[] = [{ type: "alert_list" }];
const PERSONAL_TICKET = ["tickets.assigned", "tickets.reply", "tickets.turn", "tickets.mention", "tickets.due", "tickets.overdue"];

/** What every workspace starts with: the same people and channels as before there were rules. */
export const DEFAULT_RULES: DefaultRule[] = [
  { key: "uptime", category: "uptime", name: "", targets: alerts, channels: ALL },
  { key: "speed", category: "speed", name: "", targets: alerts, channels: ALL },
  { key: "renewals", category: "renewals", name: "", targets: alerts, channels: ALL },
  { key: "content", category: "content", name: "", targets: alerts, channels: ALL },
  { key: "design", category: "design", name: "Everyone who sees the site", kinds: ["links.new_version", "links.review_requested", "links.review_done", "links.archived", "links.page_status"], targets: [{ type: "everyone" }], channels: ["in_app"] },
  { key: "design.review", category: "design", name: "Whoever looks after the design", kinds: ["links.review_requested", "links.review_done"], targets: [{ type: "site_responsible", responsibility: "design" }], channels: ["email"] },
  { key: "design.broken", category: "design", name: "Links and staging sites that stopped opening", kinds: ["links.stopped_opening", "links.staging_down"], targets: alerts, channels: ALL },
  { key: "email", category: "email", name: "", targets: alerts, channels: ALL },
  { key: "tickets", category: "tickets", name: "People on the ticket", kinds: [...PERSONAL_TICKET, "tickets.status"], targets: [{ type: "ticket_assignee" }, { type: "ticket_watchers" }, { type: "mentioned_user" }], channels: ["in_app"] },
  { key: "tickets.turn", category: "tickets", name: "Whoever has to act", kinds: PERSONAL_TICKET, targets: [{ type: "ticket_turn" }, { type: "mentioned_user" }], channels: ["email"] },
  { key: "tickets.urgent", category: "tickets", name: "Urgent tickets", kinds: ["tickets.urgent"], targets: alerts, channels: ["telegram"] },
  { key: "tickets.work", category: "tickets", name: "Work log reminders", kinds: ["worklog.overdue"], targets: alerts, channels: ["in_app", "email"] },
  { key: "chat", category: "chat", name: "Whoever is mentioned", kinds: ["chat.mention"], targets: [{ type: "mentioned_user" }], channels: ["in_app", "email"] },
  { key: "vault", category: "vault", name: "", targets: [{ type: "owners" }], channels: ALL },
  { key: "system", category: "system", name: "", targets: alerts, channels: ALL },
];

/** Adds the default rules a workspace doesn't have yet. What someone changed stays. */
export async function syncRules(ex: Executor, workspaceId: string) {
  await ex.insert(notificationRules).values(DEFAULT_RULES.map((r) => ({ ...r, workspaceId }))).onConflictDoNothing();
}
