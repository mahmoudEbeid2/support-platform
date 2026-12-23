import type { Tx } from "@/core/db/client";
import type { Fetcher, FetchResult } from "@/core/http/safe-fetch";
import type { sites } from "@/core/sites/schema";
import type { HourlyKey } from "../checks/meta";
import type { CheckConfig, MonitoringSettings } from "../config";
import type { DnsRecords } from "./dns-records";
import type { TlsInspector } from "./ssl";

export type HourlySite = Pick<
  typeof sites.$inferSelect,
  "id" | "workspaceId" | "domain" | "registrableDomain" | "url" | "hasWoocommerce" | "sitemapUrl"
>;

export interface HourlyDeps {
  get: Fetcher;
  inspectTls: TlsInspector;
  records: DnsRecords;
  now(): Date;
  /** Before a surprising answer is asked for again. */
  confirmDelayMs: number;
}

export interface HourlyCtx extends HourlyDeps {
  signal: AbortSignal;
  settings: MonitoringSettings;
  config: CheckConfig;
  /** The homepage, fetched once per run. Null when it doesn't work: then its content says nothing. */
  home(): Promise<FetchResult | null>;
  /**
   * One site speaks for a registrable domain, so `shop.example.com` and
   * `example.com` don't both alert about it.
   */
  ownsDomain: boolean;
}

/** Writes what was found. Runs in the site's transaction. */
export type Apply = (tx: Tx, now: Date) => Promise<void>;

export interface HourlyCheck {
  key: HourlyKey;
  /** Incidents it can open. They close quietly when the check is turned off. */
  kinds: string[];
  /** Talks to the network, outside the transaction. Null when it can't tell, so nothing changes. */
  collect(site: HourlySite, ctx: HourlyCtx): Promise<Apply | null>;
}
