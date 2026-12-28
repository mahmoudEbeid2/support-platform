import { setTimeout as sleep } from "node:timers/promises";
import { safeFetch } from "@/core/http/safe-fetch";
import { probeSite } from "../checks";
import { resolveHost } from "../checks/dns";
import type { Resolver, Site } from "../checks/types";
import type { Fetcher } from "@/core/http/safe-fetch";
import type { CheckConfig } from "../config";
import { networkWorks } from "../uptime";
import { checkHost, type ReachProvider } from "./external";
import { verdictOf, type ReachResult } from "./words";

export interface ReachDeps { get: Fetcher; resolve: Resolver; provider: ReachProvider; retryMs: number; waitMs?: number }
export const reachDeps: ReachDeps = { get: safeFetch, resolve: resolveHost, provider: checkHost, retryMs: 2_000 };

/** Looks at a site right now, from here and from other countries. Nothing is saved, and nobody is alerted. */
export async function lookNow(site: Site, o: { config: CheckConfig; controlUrls: string[]; external: boolean; /** What was seen a moment ago, or why nobody is asked now. */ known?: ReachResult["external"]; signal: AbortSignal }, deps: ReachDeps = reachDeps): Promise<ReachResult> {
  const host = new URL(site.url).hostname;
  const ips = deps.resolve(host).catch(() => [] as string[]);
  const ours = async (): Promise<ReachResult["ours"]> => {
    let last: ReachResult["ours"] = { state: "unsure", note: "", ms: null };
    let answered = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await sleep(deps.retryMs, undefined, { signal: o.signal });
      const r = await probeSite(site, { ...deps, config: o.config, active: new Set(["dns", "http", "wp_error"]), previous: {}, signal: o.signal });
      const bad = Object.values(r).find((x) => x.status === "fail");
      answered = !!r.http?.httpStatus;
      if (!bad) return r.http?.status === "blocked" ? { state: "blocked", note: r.http.error ?? "", ms: r.http.ms ?? null } : { state: "up", note: r.http?.details ?? "", ms: r.http?.ms ?? null };
      last = { state: "down", note: bad.details, ms: r.http?.ms ?? null };
    }
    // Without any answer it can be our own network.
    return answered || (await networkWorks(o.controlUrls, deps.get, o.signal)) ? last : { state: "unsure", note: "Our own network has a problem now", ms: null };
  };
  const [we, places, addresses] = await Promise.all([ours(), o.external && !o.known ? deps.provider.check(site.url, { get: deps.get, signal: o.signal, waitMs: deps.waitMs }) : null, ips]);
  const result = { ours: we, external: o.known ?? { state: !o.external ? "off" : places ? "done" : "failed", places: places ?? [] } } satisfies Partial<ReachResult>;
  return { ...result, verdict: verdictOf(result), host, ips: addresses };
}
