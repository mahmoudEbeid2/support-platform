import type { MonitoringSettings } from "./config";

export interface HealthInput {
  sitesDown: number;
  /** Open problems that don't take a site down and are not about an expiry date. */
  warnings: number;
  /** What expires within `EXPIRING_DAYS`, with its days left. */
  expiring: { name: string; daysLeft: number }[];
  expired: number;
}
export type HealthWeights = Pick<MonitoringSettings, "scoreDown" | "scoreWarning" | "scoreExpiring" | "scoreExpired">;

/** "About to expire", for the score. */
export const EXPIRING_DAYS = 7;

const count = (n: number, one: string, many: string) => (n === 1 ? `1 ${one}` : `${n} ${many}`);

/**
 * The overall health, 0 to 100.
 *
 *   score = 100 − down × scoreDown − warnings × scoreWarning − expiring × scoreExpiring − expired × scoreExpired
 *
 * The weights are in the monitoring settings (4, 0.5, 1 and 4 unless changed).
 * Each part is rounded up to a whole point, so any problem costs at least one
 * and the parts of the breakdown always add up to what is missing from 100.
 */
export function healthScore({ sitesDown, warnings, expiring, expired }: HealthInput, w: HealthWeights) {
  const only = expiring.length === 1 ? expiring[0] : undefined;
  const parts = [
    { points: sitesDown * w.scoreDown, reason: count(sitesDown, "site down", "sites down") },
    { points: expired * w.scoreExpired, reason: count(expired, "thing expired", "things expired") },
    { points: warnings * w.scoreWarning, reason: count(warnings, "warning", "warnings") },
    {
      points: expiring.length * w.scoreExpiring,
      reason: only ? `${only.name} expires in ${count(only.daysLeft, "day", "days")}` : `${expiring.length} things expire within ${EXPIRING_DAYS} days`,
    },
  ];
  const breakdown = parts.map((p) => ({ ...p, points: Math.ceil(p.points) })).filter((p) => p.points > 0);
  return { score: Math.max(0, 100 - breakdown.reduce((sum, p) => sum + p.points, 0)), breakdown };
}
