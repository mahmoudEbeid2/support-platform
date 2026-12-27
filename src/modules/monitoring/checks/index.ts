import { inPageThread } from "@/core/html/page-thread";
import { PageUnreadable, readOr } from "@/core/html/unreadable";
import type { wpObject } from "@/core/pages/findings";
import { mustContainCheck, pageSizeCheck, redirectCheck, slowCheck } from "./content";
import { dnsCheck } from "./dns";
import { blockedReason, httpCheck } from "./http";
import type { CheckKey } from "./meta";
import type { Check, CheckCtx, CheckResult, Page, Site } from "./types";
import { wpErrorCheck } from "./wp-error";

export const checks: Record<CheckKey, Check> = {
  dns: dnsCheck,
  http: httpCheck,
  wp_error: wpErrorCheck,
  redirect: redirectCheck,
  must_contain: mustContainCheck,
  slow: slowCheck,
  page_size: pageSizeCheck,
};

const readObject = inPageThread<typeof wpObject>("wpObject");

export type Results = Partial<Record<CheckKey, CheckResult>>;

export interface ProbeOptions extends Omit<CheckCtx, "page" | "previous"> {
  active: ReadonlySet<CheckKey>;
  previous: Partial<Record<CheckKey, Record<string, number>>>;
  /** Hears why the page could not be read. The checks that need its content are left out then. */
  onUnreadable?(err: PageUnreadable): void;
}

/**
 * Runs the checks of one site on one page fetch. A check is left out when an
 * earlier failure already explains it, so one problem gives one alert.
 */
export async function probeSite(site: Site, { active, previous, onUnreadable, ...base }: ProbeOptions): Promise<Results> {
  let fetched: Promise<Page> | undefined;
  const page = () =>
    (fetched ??= (async () => {
      const started = performance.now();
      const res = await base.get(site.url, { timeoutMs: base.config.timeoutSeconds * 1000, signal: base.signal });
      return { status: res.status, url: res.url, headers: res.headers, body: res.body, ms: Math.round(performance.now() - started) };
    })());
  const results: Results = {};
  const run = async (key: CheckKey) => {
    if (!active.has(key)) return undefined;
    let result: CheckResult;
    try {
      result = await checks[key].run(site, { ...base, page, previous: previous[key] });
    } catch (err) {
      if (!(err instanceof PageUnreadable)) throw err;
      onUnreadable?.(err);
      return undefined;
    }
    if (result.finding) {
      const { body } = await page();
      result.finding = { ...result.finding, url: site.url, object: (await readOr(readObject(body, site.url), null)) ?? undefined };
    }
    return (results[key] = result);
  };

  if ((await run("dns"))?.status === "fail") return results;
  await run("http");
  const home = await page().catch(() => null);
  base.signal.throwIfAborted();
  if (!home || blockedReason(home)) return results;

  const wp = await run("wp_error");
  if (home.status >= 400) {
    // An error page without the known texts proves nothing about WordPress.
    if (wp?.ok) delete results.wp_error;
    return results;
  }
  if (wp?.status === "fail") return results;
  await run("slow");
  if ((await run("redirect"))?.status === "fail") return results;
  await run("must_contain");
  await run("page_size");
  return results;
}
