import type { events } from "@/core/events/schema";
import { formatDate, shortDuration } from "@/ui/format";
import { checkLabel } from "./checks/meta";
import { daysLeft } from "./duration";

type Event = Pick<typeof events.$inferSelect, "type" | "payload" | "severity" | "createdAt" | "siteId">;
export type ProblemGroup = "down" | "expiry" | "other";

/** What a warning is called on the dashboard. The cause goes under it. */
const TITLES: Record<string, string> = {
  slow: "Site is slow",
  page_size: "Homepage got much smaller",
  redirect: "Site sends visitors to another domain",
  must_contain: "Required text is missing",
  domain_status: "Domain is blocked by the registry",
  domain_lock: "Domain transfer lock is off",
  domain_ns: "Nameservers changed",
  dns_a: "DNS address changed",
  dns_mx: "Email records changed",
  dns_spread: "DNS isn't the same everywhere",
  ssl: "SSL certificate is not valid",
  sitemap_broken: "Sitemap is broken",
  sitemap_pages: "Pages are missing",
  woo: "Products are missing",
  woo_api: "Product list can't be read",
  noindex: "Site is hidden from Google",
  contact: "Contact info is not the same everywhere",
  blocked: "Site blocks our checks",
};
/** Under a status or in a list, where it is clear that it is about the site. */
const SHORT: Record<string, string> = {
  ...TITLES,
  slow: "Loads slowly",
  redirect: "Redirects to another domain",
  noindex: "Hidden from Google",
  contact: "Contact info mismatch",
  domain_status: "Blocked by the registry",
  blocked: "Blocks our checks",
  expiry_domain: "Domain expired",
  expiry_renewal: "Renewal overdue",
};
export const shortTitle = (kind: string) => SHORT[kind.split(":")[0]!] ?? `${checkLabel(kind)} problem`;
const NAMES: Record<string, string> = { domain: "Domain", ssl: "SSL certificate", renewal: "Renewal" };

export const sentence = (text: unknown) => {
  const s = String(text ?? "").trim();
  return s && `${s[0]!.toUpperCase()}${s.slice(1)}${/[.!?]$/.test(s) ? "" : "."}`;
};
const plural = (n: number) => `${n} day${n === 1 ? "" : "s"}`;

/** Two events with the same key are about the same problem: an alert that was repeated because it got worse. */
export function problemKey({ type, payload, siteId }: Event) {
  if (type === "monitoring.site_down") return `${siteId}:down`;
  if (type.startsWith("monitoring.expiry_")) return `expiry:${payload.kind}:${payload.id}`;
  return `${siteId}:${payload.check ?? type}`;
}

export const problemGroup = (type: string): ProblemGroup =>
  type === "monitoring.site_down" ? "down" : type.startsWith("monitoring.expiry_") ? "expiry" : "other";

/** For the history of a site: shorter than the alert. Null for events that are clear already. */
export function siteEventText({ type, payload: p }: Pick<Event, "type" | "payload">) {
  const lasted = () => shortDuration(Date.parse(String(p.until)) - Date.parse(String(p.since)));
  switch (type) {
    case "monitoring.site_down": return { title: "Site went down", text: sentence(p.cause) };
    case "monitoring.site_up": return { title: "Site is back online", text: `It was down for ${lasted()}.` };
    case "monitoring.site_blocked": return { title: "Site started to block our checks", text: sentence(p.cause) };
    case "monitoring.site_unblocked": return { title: "Site answers our checks again", text: `It blocked us for ${lasted()}.` };
    case "monitoring.check_failing":
    case "monitoring.check_critical": return { title: shortTitle(String(p.check)), text: sentence(p.cause) };
    case "monitoring.expiry_soon":
    case "monitoring.expiry_urgent": {
      const days = Number(p.daysLeft);
      const when = days > 0 ? `was about to expire in ${plural(days)}` : days === 0 ? "expired" : `expired ${plural(-days)} before`;
      return { title: `${NAMES[String(p.kind)] ?? "Renewal"} ${when}`, text: `${p.name}, ${formatDate(String(p.expiresAt), "UTC", false)}.` };
    }
    case "monitoring.expiry_renewed": {
      const what = String(p.kind);
      return { title: what === "renewal" ? `${p.name} was renewed` : `${NAMES[what] ?? "Renewal"} was renewed`, text: `Good until ${formatDate(String(p.expiresAt), "UTC", false)}.` };
    }
    case "monitoring.check_recovered": return { title: `Solved: ${shortTitle(String(p.check)).replace(/^[A-Z](?=[a-z])/, (c) => c.toLowerCase())}`, text: `It lasted ${lasted()}.` };
    case "monitoring.dns_reached": return { title: "DNS change reached everywhere", text: `${p.host} points to ${(p.now as string[]).join(", ")} in all ${p.places} places. It took ${lasted()}.` };
    default: return null;
  }
}

/** A problem in plain words: what happened, and what was done or what to do. */
export function problemText({ type, payload: p, createdAt }: Event, o: { now: Date; date: (d: Date) => string; registrar?: string | null }) {
  const since = p.since ? new Date(String(p.since)) : createdAt;
  const lasts = (title: string) => `${title} · ${shortDuration(o.now.getTime() - since.getTime())}`;
  switch (type) {
    case "monitoring.site_down":
      return { title: lasts("Site is down"), short: "Site down", text: `${sentence(p.cause)}${Number(p.attempts) > 1 ? ` We checked it ${p.attempts} times to be sure.` : ""}` };
    case "monitoring.site_blocked":
      return { title: lasts(TITLES.blocked!), short: SHORT.blocked!, text: `${sentence(p.cause)} Until then we can't tell if it is up or down.` };
    case "monitoring.expiry_soon":
    case "monitoring.expiry_urgent": {
      const at = new Date(String(p.expiresAt));
      const days = daysLeft(at, o.now);
      const when = days > 0 ? `expires in ${plural(days)}` : days === 0 ? "expired today" : `expired ${plural(-days)} ago`;
      const where = p.kind === "domain" && o.registrar ? ` at ${o.registrar}` : "";
      const title = `${NAMES[String(p.kind)] ?? "Renewal"} ${when}`;
      return {
        title,
        short: title,
        text: days > 0 ? `Renew ${p.name}${where} before ${o.date(at)}.` : `${p.name} ended on ${o.date(at)}. Renew it${where} now.`,
      };
    }
    case "monitoring.registrar_changed":
      return { title: "Domain moved to another registrar", short: "Domain moved to another registrar", text: `From ${p.from} to ${p.to}. If nobody planned it, contact the old registrar now.` };
    case "monitoring.email_provider_changed":
      return { title: "Email provider changed", short: "Email provider changed", text: `From ${p.from} to ${p.to}. If nobody planned it, the client's email is at risk.` };
    case "monitoring.monitor_network_issue":
      return { title: lasts("Our monitoring server has a network problem"), short: "Monitoring network problem", text: `${p.failed} of ${p.checked} sites failed while our own network didn't work, so none was marked as down because of it. Checks can't be trusted until this is solved.` };
    default:
      return { title: lasts(TITLES[String(p.check)] ?? `${checkLabel(p.check)} problem`), short: shortTitle(String(p.check)), text: sentence(p.cause) };
  }
}
