import type { MonitoringSettings } from "./config";

/** `tone` is the severity the problem is shown with: red is critical, amber a warning. */
export interface HealthProblem {
  tone: "bad" | "warn";
  short: string;
}
export type HealthWeights = Pick<MonitoringSettings, "scoreCritical" | "scoreWarning">;
const NAMED = 3;

/**
 * The overall health, 0 to 100, from the open problems on the dashboard:
 *
 *   score = 100 − critical × scoreCritical − warnings × scoreWarning
 *
 * Everything shown in red counts the same: a site that is down, one hidden from
 * Google, something expired. The weights are in the monitoring settings, 4 and
 * 0.5 unless changed. Rounded down, so it is only 100 when nothing is wrong.
 */
export function healthScore(problems: HealthProblem[], w: HealthWeights) {
  const part = (tone: HealthProblem["tone"], each: number, one: string, many: string) => {
    const own = problems.filter((p) => p.tone === tone);
    const names = [...new Set(own.map((p) => p.short))].map((name) => {
      const n = own.filter((p) => p.short === name).length;
      return n > 1 ? `${name} (${n})` : name;
    });
    const more = names.length - NAMED;
    return {
      points: own.length * each,
      reason: `${own.length} ${own.length === 1 ? one : many}`,
      detail: names.slice(0, NAMED).join(", ") + (more > 0 ? `, and ${more} more` : ""),
    };
  };
  const breakdown = [part("bad", w.scoreCritical, "critical problem", "critical problems"), part("warn", w.scoreWarning, "warning", "warnings")].filter((p) => p.points > 0);
  return { score: Math.max(0, Math.floor(100 - breakdown.reduce((total, p) => total + p.points, 0))), breakdown };
}
