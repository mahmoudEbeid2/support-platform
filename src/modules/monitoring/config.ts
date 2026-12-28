import { z } from "zod";
import { httpUrl } from "@/core/validation";
import type { SettingKey } from "./checks/meta";
import { MAX_RESOLVERS, RESOLVERS } from "./spread/resolvers";

export const REACH_PROVIDERS = ["globalping", "check-host"] as const;

const timeoutSeconds = z.coerce.number().int().min(3).max(30);
const slowSeconds = z.coerce.number().min(0.5).max(30);
const pageSizeDropPercent = z.coerce.number().int().min(10).max(99);

const wooDropPercent = z.coerce.number().int().min(1).max(99);
const wooMinDrop = z.coerce.number().int().min(1).max(1000);
const manyPagesPercent = z.coerce.number().int().min(1).max(99);
const sitemapSample = z.coerce.number().int().min(0).max(200);

const points = z.coerce.number().min(0).max(100);

/** Workspace defaults. The limits keep a full run inside the job timeout. */
export const monitoringSettingsSchema = z.object({
  timeoutSeconds,
  slowSeconds,
  pageSizeDropPercent,
  /** A category that loses more than this, and at least `wooMinDrop` products, is an alert. */
  wooDropPercent,
  wooMinDrop,
  /** More missing pages than this part of the sitemap are one urgent alert. */
  manyPagesPercent,
  /** Pages in the sitemap to ask for in each run, in turn. 0 turns it off. */
  sitemapSample,
  /** A site that blocks us this long is no longer monitored, so say it once. */
  blockedAlertMinutes: z.coerce.number().int().min(5).max(1440),
  retries: z.coerce.number().int().min(0).max(2),
  concurrency: z.coerce.number().int().min(5).max(30),
  /** Days before an expiry date to send an alert. */
  expiryDays: z
    .array(z.coerce.number().int().min(1).max(365))
    .min(1, "Enter at least one number")
    .max(12)
    .transform((days) => [...new Set(days)].sort((a, b) => b - a)),
  controlUrls: z.array(httpUrl).min(1, "Enter at least one URL").max(5),
  /** "Is it really down?" also asks a public service that looks from other countries. It gets the address of the site. */
  externalCheck: z.boolean(),
  /** Who looks from there. */
  reachProvider: z.enum(REACH_PROVIDERS),
  /** The public DNS servers that are asked about every site. */
  dnsResolvers: z.array(z.object({
    place: z.string().trim().min(1, "Write the place first, like: Turkey, Teknet, 31.7.37.37").max(60),
    name: z.string().trim().min(1).max(60),
    ip: z.union([z.ipv4(), z.ipv6()], "Each line ends with an IP address, like: Turkey, Teknet, 31.7.37.37"),
  })).min(1, "Enter at least one DNS server").max(MAX_RESOLVERS).refine((l) => new Set(l.map((r) => r.ip)).size === l.length, "The same DNS server is there twice"),
  /** Points each problem takes off the overall health. See `healthScore`. */
  scoreCritical: points,
  scoreWarning: points,
});
export type MonitoringSettings = z.infer<typeof monitoringSettingsSchema>;

export const monitoringDefaults: MonitoringSettings = {
  timeoutSeconds: 15,
  slowSeconds: 5,
  pageSizeDropPercent: 70,
  wooDropPercent: 20,
  wooMinDrop: 3,
  manyPagesPercent: 20,
  sitemapSample: 20,
  blockedAlertMinutes: 60,
  retries: 2,
  concurrency: 10,
  expiryDays: [60, 30, 14, 7, 3, 1],
  controlUrls: ["https://www.cloudflare.com", "https://www.google.com", "https://www.wikipedia.org"],
  externalCheck: false,
  reachProvider: "globalping",
  dnsResolvers: RESOLVERS,
  scoreCritical: 4,
  scoreWarning: 0.5,
};

const optional = <T extends z.ZodType>(schema: T) => z.preprocess((v) => (v === "" || v === null ? undefined : v), schema.optional());

/** `site_check_settings.config` for each check. */
export const siteConfigSchemas = {
  dns: z.object({}),
  http: z.object({ timeoutSeconds: optional(timeoutSeconds) }),
  wp_error: z.object({}),
  redirect: z.object({ allowedHosts: z.array(z.string().max(253)).max(20).default([]) }),
  must_contain: z.object({ text: z.string().trim().max(500).default("") }),
  slow: z.object({ slowSeconds: optional(slowSeconds) }),
  domain: z.object({}),
  dns_records: z.object({}),
  ssl: z.object({}),
  sitemap: z.object({ manyPagesPercent: optional(manyPagesPercent), sitemapSample: optional(sitemapSample) }),
  woo: z.object({ wooDropPercent: optional(wooDropPercent), wooMinDrop: optional(wooMinDrop) }),
  noindex: z.object({}),
  contact: z.object({}),
  page_size: z.object({ pageSizeDropPercent: optional(pageSizeDropPercent) }),
} satisfies Record<SettingKey, z.ZodType>;

export type SiteConfigs = { [K in SettingKey]: z.output<(typeof siteConfigSchemas)[K]> };

/** What the checks of one site run with: workspace defaults, then the site's overrides. */
export interface CheckConfig {
  timeoutSeconds: number;
  slowSeconds: number;
  pageSizeDropPercent: number;
  wooDropPercent: number;
  wooMinDrop: number;
  manyPagesPercent: number;
  sitemapSample: number;
  /** Hosts without `www.`. */
  allowedHosts: string[];
  text: string;
}

export interface StoredCheckSettings {
  check: string;
  enabled: boolean;
  config: Record<string, unknown>;
}

export function siteConfig<K extends SettingKey>(rows: StoredCheckSettings[], check: K): SiteConfigs[K] {
  const parsed = siteConfigSchemas[check].safeParse(rows.find((r) => r.check === check)?.config ?? {});
  // A value that is no longer valid falls back to the defaults instead of stopping the checks.
  return (parsed.success ? parsed.data : siteConfigSchemas[check].parse({})) as SiteConfigs[K];
}

export function mergeConfig(settings: MonitoringSettings, rows: StoredCheckSettings[]): CheckConfig {
  return {
    timeoutSeconds: siteConfig(rows, "http").timeoutSeconds ?? settings.timeoutSeconds,
    slowSeconds: siteConfig(rows, "slow").slowSeconds ?? settings.slowSeconds,
    pageSizeDropPercent: siteConfig(rows, "page_size").pageSizeDropPercent ?? settings.pageSizeDropPercent,
    wooDropPercent: siteConfig(rows, "woo").wooDropPercent ?? settings.wooDropPercent,
    wooMinDrop: siteConfig(rows, "woo").wooMinDrop ?? settings.wooMinDrop,
    manyPagesPercent: siteConfig(rows, "sitemap").manyPagesPercent ?? settings.manyPagesPercent,
    sitemapSample: siteConfig(rows, "sitemap").sitemapSample ?? settings.sitemapSample,
    allowedHosts: siteConfig(rows, "redirect").allowedHosts,
    text: siteConfig(rows, "must_contain").text,
  };
}

/** Enabled for this site, and with everything it needs to run. */
export function isActive(check: SettingKey, rows: StoredCheckSettings[], config: CheckConfig) {
  if (rows.find((r) => r.check === check)?.enabled === false) return false;
  return check !== "must_contain" || config.text !== "";
}
