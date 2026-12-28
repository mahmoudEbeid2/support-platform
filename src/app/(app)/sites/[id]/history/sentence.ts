import { describeAction, describeData } from "@/app/(app)/admin/activity/words";
import { SETTINGS_META } from "@/modules/monitoring/checks/meta";
import { sentence } from "@/modules/monitoring/problem-text";
import type { HistoryAction } from "@/modules/monitoring/site-history";
import { PRIORITY_LABELS, STATUS_LABELS, TYPE_LABELS } from "@/modules/tickets/constants";
import { formatDate } from "@/ui/format";

/** Where the saved name of a change is not the word people use. */
const WORDS: Record<string, string> = { Access: "team", "Notes changed": "notes", "Login changed": "login", "Has woocommerce": "WooCommerce", "Renews at": "date", "Registrable domain": "registered domain", "Dns": "DNS provider" };
const ACCEPTED: Record<string, string> = { sitemap: "The missing pages were removed on purpose", woo: "The missing products were removed on purpose", dns: "The new DNS and email records are normal now" };

const date = (v: string) => (/^\d{4}-\d{2}-\d{2}/.test(v) ? formatDate(v.slice(0, 10), "UTC", false) : v);
const lower = (s: string) => (/^[A-Z][a-z]/.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

/** "Rahma changed the checks of this site", and what exactly. */
export function actionSentence({ person, action, target, data, problem }: Pick<HistoryAction, "person" | "action" | "target" | "data" | "problem">): { title: string; hint: string | null } {
  const { text } = describeAction(action);
  const what = action === "event.ack" ? ` ${lower(problem ?? "a problem")}` : /^(renewal|ticket|worklog)\.(?!reminders$)/.test(action) ? ` ${target ?? ""}` : action === "monitoring.manual_expiry" ? "" : /^(monitoring|worklog)\./.test(action) ? " this site" : "";
  // "set the domain's expiry date of": nothing follows here.
  const said = action === "monitoring.manual_expiry" ? text.replace(/ of$/, "") : text;
  return { title: `${person} ${said}${what}`.trimEnd(), hint: hintOf(action, data) };
}

/** "Status: New → In progress". Who it was assigned to is only an ID here. */
function ticketHint(data: NonNullable<HistoryAction["data"]>) {
  const say = (v: unknown, words: Record<string, string>) => (v ? (words[String(v)] ?? date(String(v))) : "nothing");
  const parts = ([["status", "Status", STATUS_LABELS], ["priority", "Priority", PRIORITY_LABELS], ["type", "Type", TYPE_LABELS], ["due", "Due", {}]] as const).flatMap(([key, label, words]) => {
    const v = data[key];
    return typeof v === "object" && v !== null && "from" in v && "to" in v && v.from !== v.to ? [`${label}: ${say(v.from, words)} → ${say(v.to, words)}`] : [];
  });
  return parts.join(". ") || null;
}

function hintOf(action: string, data: HistoryAction["data"]) {
  if (action === "event.ack" || !data) return null;
  if (action === "monitoring.accept_change") return ACCEPTED[String(data.kind)] ?? null;
  if (action === "monitoring.reach") return typeof data.result === "string" ? data.result : null;
  if (action === "monitoring.dns_fine") return typeof data.answers === "string" ? data.answers : null;
  if (action === "monitoring.accept_page_size") return "The homepage is meant to be this small";
  if (action === "monitoring.false_alarm" || action === "monitoring.false_alarm_undo") return sentence(data.cause || data.check);
  if (action === "monitoring.settings_change") {
    const checks = Object.keys(data).map((k) => (SETTINGS_META as Record<string, { label: string }>)[k]?.label ?? k);
    return checks.length ? `Changed: ${checks.join(", ")}` : null;
  }
  if (action.startsWith("ticket.")) return ticketHint(data);
  // Which site is clear here.
  const about = Object.fromEntries(Object.entries(data).filter(([key]) => key !== "siteId"));
  if (/^worklog\.(create|delete)$/.test(action)) return null;
  const details = describeData(about, {});
  const moved = details.find((d) => d.label === "Renews at" || (d.label === "Date" && action === "monitoring.manual_expiry"));
  const dates = moved && `Date: ${date(moved.from ?? "nothing")} → ${date(moved.to)}`;
  const rest = details.filter((d) => d !== moved).map((d) => WORDS[d.label] ?? lower(d.label));
  return [dates, rest.length > 0 && `Changed: ${rest.join(", ")}`].filter(Boolean).join(". ") || null;
}
