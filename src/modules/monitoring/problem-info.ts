import type { EventFacts, ProblemInfo } from "@/core/modules/types";
import { formatDate, shortDuration } from "@/ui/format";
import { problemPath } from "./paths";
import { problemGroup, problemKey, problemText } from "./problem-text";

/** The part of the site's page that says more about it. */
export function placeOf({ type, payload: p, siteId }: Pick<EventFacts, "type" | "payload" | "siteId">): { href: string; label: string } {
  if (!siteId) return problemGroup(type) === "expiry" ? { href: "/renewals", label: "Renewals" } : { href: "/dashboard", label: "Dashboard" };
  const tab = (key: string, label: string) => ({ href: `/sites/${siteId}/${key}`, label });
  if (p.incident && p.pagesTotal) return { href: problemPath(siteId, String(p.incident)), label: "What we found" };
  const kind = String(p.check ?? "");
  if (/^(sitemap|woo|noindex|contact)/.test(kind)) return tab("content", "Content");
  if (kind === "dns_spread") return tab("uptime#where", "Uptime");
  if (/^dns_/.test(kind) || type === "monitoring.email_provider_changed") return tab("renewals#dns", "Renewals");
  if (problemGroup(type) === "expiry" || /^(domain_|ssl)/.test(kind) || type === "monitoring.registrar_changed") return tab("renewals", "Renewals");
  return tab("uptime", "Uptime");
}

/** What the rest of the app may know about an open problem of this module. */
export function problemInfo(e: EventFacts, ctx: { now: Date; date(d: Date): string }): ProblemInfo {
  const { type, payload: p } = e;
  const group = problemGroup(type);
  const text = problemText(e, ctx);
  const since = p.since ? new Date(String(p.since)) : e.createdAt;
  const lasted = (at: Date) => shortDuration(at.getTime() - since.getTime());
  const isDomain = p.kind === "domain" || /^(domain_|dns_)/.test(String(p.check)) || /_(registrar|provider)_changed$/.test(type) || type === "monitoring.registrar_changed";
  return {
    ...text,
    // The days left in the title would be wrong tomorrow.
    ...(group === "expiry" && { short: `Renew ${p.kind === "ssl" ? "the SSL certificate of " : ""}${p.name}`, text: `${p.name} ${new Date(String(p.expiresAt)) > e.createdAt ? "expires" : "expired"} on ${formatDate(String(p.expiresAt), "UTC", false)}.` }),
    key: problemKey(e),
    occurrence: String((group === "expiry" ? p.expiresAt : p.since) ?? e.id),
    solved: (at) =>
      group === "down" ? `Back online after ${lasted(at)}`
      : group === "expiry" ? "Not about to expire any more"
      : type === "monitoring.site_blocked" ? `The site answers our checks again, after ${lasted(at)}`
      : type === "monitoring.monitor_network_issue" ? `Our network is back after ${lasted(at)}`
      : `Solved after ${lasted(at)}`,
    ticket: { source: group === "expiry" ? "renewals" : "monitoring", type: isDomain ? "domain" : "technical", ...placeOf(e) },
  };
}
