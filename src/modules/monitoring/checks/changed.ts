import type { MonitoringSettings, SiteConfigs } from "../config";
import type { SettingKey } from "./meta";

/** The checks of a site that don't run like on the other sites: turned off, with another number, or with a text or hosts of its own. */
export function changedChecks(switches: { key: SettingKey; enabled: boolean }[], config: SiteConfigs, defaults: MonitoringSettings): SettingKey[] {
  const usual = defaults as unknown as Record<string, unknown>;
  // A number that is the same as the default changes nothing.
  const differs = ([name, value]: [string, unknown]) => (Array.isArray(value) ? value.length > 0 : value !== undefined && value !== null && value !== "" && value !== usual[name]);
  return switches.filter(({ key, enabled }) => !enabled || Object.entries(config[key]).some(differs)).map((s) => s.key);
}
