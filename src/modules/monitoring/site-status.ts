import type { OpenProblem } from "./open-problems";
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

/**
 * The badge of a site, from the same open problems as its cards and the health
 * score. Never milder than the worst of them. `state` is what the last check saw.
 */
export function siteLook(paused: boolean, state: string | null, problems: Pick<OpenProblem, "group" | "tone" | "kind" | "short" | "cause">[]): SiteLook {
  const look = (status: SiteStatus, o: Partial<SiteLook> = {}): SiteLook => ({ status, label: null, onlySlow: false, reason: null, ...o });
  if (paused) return look("paused");
  const others = problems.length - 1;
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
