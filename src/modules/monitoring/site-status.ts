import type { Lifecycle } from "@/core/sites/constants";
import type { OpenProblem } from "./open-problems";
import { sentence } from "./problem-text";
import type { SiteStatus } from "./statuses";

export interface SiteLook {
  status: SiteStatus;
  /** On the badge in place of the status: the critical problem itself. */
  label: string | null;
  /** Its only problem is that it is slow. */
  onlySlow: boolean;
  /** Under the badge: why, or what else. */
  reason: string | null;
}

const more = (n: number) => `${n} more problem${n === 1 ? "" : "s"}`;

/** The one the badge of the site is about. */
export const mainProblem = <P extends Pick<OpenProblem, "group" | "tone">>(problems: P[]): P | null =>
  problems.find((p) => p.group === "down") ?? problems.find((p) => p.tone === "bad") ?? problems[0] ?? null;

/** Under the badge in the table: the reason, or what to do. The badge itself says the rest. */
export function shortReason(look: SiteLook, problems: Pick<OpenProblem, "group" | "tone" | "kind" | "short" | "cause" | "about">[], renewAt: string | null) {
  const main = mainProblem(problems);
  if (!main || (look.status !== "critical" && !look.onlySlow)) return look.reason;
  // "The site is hidden from Google: robots.txt closes the whole site"
  const why = main.about === "domain" && renewAt ? `Renew at ${renewAt}` : main.kind === "noindex" ? sentence(main.cause.split(": ").slice(1).join(": ")).replace(/\.$/, "") : main.cause;
  if (!why) return look.reason;
  return problems.length > 1 ? `${why}, and ${more(problems.length - 1)}` : why;
}

/**
 * The badge of a site, from the same open problems as its cards and the health
 * score. Never milder than the worst of them. `state` is what the last check saw.
 */
export function siteLook(lifecycle: Lifecycle, state: string | null, problems: Pick<OpenProblem, "group" | "tone" | "kind" | "short" | "cause">[]): SiteLook {
  const look = (status: SiteStatus, o: Partial<SiteLook> = {}): SiteLook => ({ status, label: null, onlySlow: false, reason: null, ...o });
  const others = problems.length - 1;
  // In the lists these are only its dates, domain and certificate: they alert all the same.
  if (lifecycle === "building" || lifecycle === "coming_soon" || lifecycle === "paused") return look(lifecycle, { reason: problems.length ? problems[0]!.short + (others ? `, and ${more(others)}` : "") : null });
  // While a site that was down only blocks us, the outage stays open.
  const outage = problems.find((p) => p.group === "down");
  if (outage || state === "down") return look("down", { reason: outage ? outage.cause + (others ? `, and ${more(others)}` : "") : null });
  const critical = problems.find((p) => p.tone === "bad");
  if (critical) return look("critical", { label: critical.short, reason: others ? `And ${more(others)}` : null });
  if (state === "blocked") return look("blocked");
  if (problems.length) {
    const onlySlow = problems.every((p) => p.kind === "slow");
    // The badge says "Slow" already.
    return look("warning", { onlySlow, reason: onlySlow ? null : problems[0]!.short + (others ? `, and ${more(others)}` : "") });
  }
  return look(state === "up" ? "up" : "unknown");
}
