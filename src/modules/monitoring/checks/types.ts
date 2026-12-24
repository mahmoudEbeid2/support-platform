import type { FetchResult, Fetcher } from "@/core/http/safe-fetch";
import type { PageFinding } from "@/core/pages/findings";
import type { sites } from "@/core/sites/schema";
import type { CheckConfig } from "../config";
import type { CheckKey } from "./meta";

export type Site = Pick<typeof sites.$inferSelect, "id" | "workspaceId" | "domain" | "url">;

export interface CheckResult {
  ok: boolean;
  /** `blocked`: the site refuses our requests, so we can't tell. */
  status: "ok" | "fail" | "blocked";
  httpStatus?: number;
  ms?: number;
  /** Short, for tables. */
  error?: string;
  /** What exactly went wrong, for people. */
  details: string;
  /** What to look for on the page. `probeSite` adds which page it is. */
  finding?: Omit<PageFinding, "url" | "object"> & Partial<Pick<PageFinding, "url" | "object">>;
  /** Kept in `check_state` and handed to the next run as `ctx.previous`. */
  metrics?: Record<string, number>;
}

export interface Page extends FetchResult {
  ms: number;
}

/** Addresses of a host. Rejects with the DNS error code. */
export type Resolver = (host: string) => Promise<string[]>;

export interface CheckCtx {
  get: Fetcher;
  resolve: Resolver;
  config: CheckConfig;
  signal: AbortSignal;
  /** The homepage, fetched once and shared by the checks. */
  page(): Promise<Page>;
  /** `metrics` of this check's last result. */
  previous?: Record<string, number>;
}

export interface Check {
  key: CheckKey;
  run(site: Site, ctx: CheckCtx): Promise<CheckResult>;
}

type Extra = Omit<CheckResult, "ok" | "status" | "details" | "error">;
export const pass = (details = "", extra: Extra = {}): CheckResult => ({ ok: true, status: "ok", details, ...extra });
export const fail = (error: string, details = error, extra: Extra = {}): CheckResult => ({ ok: false, status: "fail", error, details, ...extra });
export const blocked = (error: string, details = error, extra: Extra = {}): CheckResult => ({ ok: false, status: "blocked", error, details, ...extra });
