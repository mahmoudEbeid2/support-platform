import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, isNull } from "drizzle-orm";
import pLimit from "p-limit";
import { db } from "@/core/db/client";
import { describeError, type Fetcher } from "@/core/http/safe-fetch";
import { decodeEntities, findSitemap } from "@/core/sites/discovery";
import { sites } from "@/core/sites/schema";
import { isStale, readBaseline, readSnapshot, saveBaseline, saveSnapshot, syncProblem } from "../problems";
import type { HourlyCheck, HourlyCtx } from "./types";

export const MAX_URLS = 50_000;
/** An index, its indexes, and their sitemaps. */
const MAX_DEPTH = 3;
const MAX_FILES = 500;
const MAX_BYTES = 20 * 1024 * 1024;
/** Disappeared pages we ask for in one run. */
const MAX_CHECKED = 50;
/** For one site, so a slow one doesn't hold up the others. */
const BUDGET_MS = 4 * 60_000;

/** The sitemap itself is the problem, not its pages. */
export class SitemapError extends Error {}

const root = /<(?:\w+:)?(urlset|sitemapindex)[\s>/]/i;

function parse(body: string, url: string) {
  const xml = body.replace(/<!--[\s\S]*?-->/g, "");
  const kind = xml.slice(0, 5000).match(root)?.[1]?.toLowerCase();
  if (!kind) throw new SitemapError(`${url} is not a sitemap`);
  const cut = Buffer.byteLength(body) >= MAX_BYTES;
  const closed = new RegExp(`</(?:\\w+:)?${kind}\\s*>|<(?:\\w+:)?${kind}[^>]*/>`, "i").test(xml);
  if (!closed && !cut) throw new SitemapError(`${url} has broken XML`);
  const locs: string[] = [];
  // Only <loc>: <image:loc> and the like are not pages.
  for (const m of xml.matchAll(/<loc>\s*(?:<!\[CDATA\[)?\s*([^<\]]+?)\s*(?:\]\]>)?\s*<\/loc>/gi)) {
    try {
      const loc = new URL(decodeEntities(m[1]!), url);
      loc.hash = "";
      if (/^https?:$/.test(loc.protocol)) locs.push(loc.href);
    } catch {
      // One bad line doesn't make the rest useless.
    }
  }
  return { index: kind === "sitemapindex", locs };
}

/** Two spellings of one page: http or https, with or without the last slash. */
export function pageKey(href: string) {
  const u = new URL(href);
  const path = u.pathname.replace(/\/+$/, "").replace(/%[0-9a-f]{2}/gi, (x) => x.toUpperCase());
  return u.host + path + u.search;
}

/** All the pages in a sitemap and the ones it points to. Any file that fails makes it broken. */
export async function readSitemap(url: string, get: Fetcher, o: { signal: AbortSignal; retryMs: number }) {
  const load = async (file: string) => {
    let problem = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt) await sleep(o.retryMs, undefined, { signal: o.signal });
      try {
        const res = await get(file, { maxBytes: MAX_BYTES, timeoutMs: 30_000, signal: o.signal });
        if (res.status === 200) return parse(res.body, file);
        problem = `${file} returned HTTP ${res.status}`;
      } catch (err) {
        o.signal.throwIfAborted();
        problem = err instanceof SitemapError ? err.message : `${file}: ${describeError(err)}`;
      }
    }
    throw new SitemapError(problem);
  };
  const pages = new Map<string, string>();
  const seen = new Set([url]);
  const limit = pLimit(3);
  let level = [url];
  for (let depth = 0; level.length && depth <= MAX_DEPTH; depth++) {
    const next: string[] = [];
    for (const { index, locs } of await Promise.all(level.map((file) => limit(load, file)))) {
      for (const loc of locs) {
        if (!index) {
          if (pages.size < MAX_URLS) pages.set(pageKey(loc), loc);
        } else if (!seen.has(loc) && seen.size < MAX_FILES) {
          seen.add(loc);
          next.push(loc);
        }
      }
    }
    level = pages.size < MAX_URLS ? next : [];
  }
  if (!pages.size) throw new SitemapError(`${url} is empty`);
  return pages;
}

/** 404 or 410 when the page is gone, 200 when it answers, null when we can't tell. */
export async function pageStatus(url: string, get: Fetcher, signal: AbortSignal): Promise<number | null> {
  for (const method of ["HEAD", "GET"] as const) {
    try {
      const { status } = await get(url, { method, maxBytes: 1024, signal });
      if (status < 300) return 200;
      // Some servers don't support HEAD, or answer it wrongly. Only GET counts as "gone".
      if (method === "GET" && (status === 404 || status === 410)) return status;
    } catch {
      signal.throwIfAborted();
    }
  }
  return null;
}

export interface Missing {
  url: string;
  /** Null when there were too many to ask for each one. */
  status: number | null;
}
/** The baseline. The snapshot has the same, plus the pages that are missing now. */
export interface SitemapData {
  domain: string;
  urls: string[];
}
export interface SitemapSnapshot extends SitemapData {
  missing: Missing[];
}
export interface SitemapSummary {
  count: number;
  missingCount: number;
  missing: Missing[];
}

const shuffle = <T>(list: T[]) => {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
};
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
const sameUrls = (a: string[], b: string[]) => a.length === b.length && new Set([...a, ...b]).size === new Set(a).size;

async function compare(site: { id: string; domain: string }, pages: Map<string, string>, ctx: HourlyCtx, signal: AbortSignal) {
  const stored = await readBaseline<SitemapData>(db, site.id, "sitemap");
  // A site that moved to another domain starts over.
  const base = stored?.data.domain === site.domain ? stored : null;
  const last = await readSnapshot<SitemapSnapshot, SitemapSummary>(db, site.id, "sitemap");
  const normal = new Map((base?.data.urls ?? []).map((u) => [pageKey(u), u]));
  const known = (base && last?.data.missing ? last.data.missing : []).filter((m) => !pages.has(pageKey(m.url)));
  const knownKeys = new Set(known.map((m) => pageKey(m.url)));
  const left = [...normal].filter(([key]) => !pages.has(key) && !knownKeys.has(key)).map(([, url]) => url);

  const limit = pLimit(5);
  const ask = (urls: string[]) => Promise.all(urls.map((url) => limit(async () => ({ url, status: await pageStatus(url, ctx.get, signal) }))));
  // Any order, so pages that never give a clear answer don't block the others.
  const checked = await ask(shuffle(left).slice(0, MAX_CHECKED));
  const gone: Missing[] = checked.filter((c) => c.status !== null && c.status !== 200);
  const alive = checked.filter((c) => c.status === 200).map((c) => c.url);

  // Many pages: what the sample says goes for all of them.
  const isMany = (n: number) => n >= 5 && n > (normal.size * ctx.config.manyPagesPercent) / 100;
  let fresh = gone;
  if (left.length > checked.length && isMany((gone.length / checked.length) * left.length)) {
    const asked = new Set(checked.map((c) => c.url));
    fresh = [...gone, ...left.filter((url) => !asked.has(url)).map((url) => ({ url, status: null }))];
  }

  // Use the rest of the budget to see if known ones came back, those we know least about first.
  const again = [...known].sort((a, b) => Number(a.status !== null) - Number(b.status !== null)).slice(0, MAX_CHECKED - checked.length);
  const second = new Map((await ask(again.map((m) => m.url))).map((c) => [c.url, c.status]));
  const back = again.filter((m) => second.get(m.url) === 200).map((m) => m.url);
  const kept = known.filter((m) => !back.includes(m.url)).map((m) => ({ url: m.url, status: second.get(m.url) ?? m.status }));
  // Those we just asked for go last, so the next run asks for others.
  const missing = [...kept.filter((m) => !second.has(m.url)), ...kept.filter((m) => second.has(m.url)), ...fresh];

  // Pages that still work were only taken out of the sitemap. That's a normal change.
  for (const url of [...alive, ...back]) normal.delete(pageKey(url));
  for (const [key, url] of pages) normal.set(key, url);
  return { stored, base, last, missing, fresh, many: isMany(missing.length), normal: [...normal.values()] };
}

export const sitemapCheck: HourlyCheck = {
  key: "sitemap",
  kinds: ["sitemap_broken", "sitemap_pages"],
  async collect(site, ctx) {
    if (!(await ctx.home())) return null;
    const signal = AbortSignal.any([ctx.signal, AbortSignal.timeout(BUDGET_MS)]);
    const url = site.sitemapUrl ?? (await findSitemap(new URL(site.url).origin, (u, o) => ctx.get(u, { ...o, signal })));
    // Never had one, so nothing broke.
    if (!url) return null;
    let pages: Map<string, string>;
    try {
      pages = await readSitemap(url, ctx.get, { signal, retryMs: ctx.confirmDelayMs });
    } catch (err) {
      if (!(err instanceof SitemapError)) throw err;
      return async (tx, now) => {
        // The baseline stays, and no page is called missing because of this.
        await syncProblem(tx, site, "sitemap_broken", {
          severity: "warning", cause: `the sitemap is broken: ${err.message}`,
          lines: ["Google can't read it either. Missing pages are not checked until it works again."],
        }, now);
      };
    }
    const r = await compare(site, pages, ctx, signal);
    return async (tx, now) => {
      if (await isStale(tx, site.id, "sitemap", r.stored, r.last)) return;
      if (!site.sitemapUrl) await tx.update(sites).set({ sitemapUrl: url }).where(and(eq(sites.id, site.id), isNull(sites.sitemapUrl)));
      await syncProblem(tx, site, "sitemap_broken", null, now);

      const { missing, fresh, many } = r;
      const errors = missing.filter((m) => m.status !== null).length;
      const list = (fresh.length ? fresh : missing).filter((m) => m.status !== null).slice(0, 20);
      const more = (fresh.length || missing.length) - list.length;
      await syncProblem(tx, site, "sitemap_pages", missing.length ? {
        severity: many ? "critical" : "warning",
        cause: many
          ? `many pages disappeared: ${missing.length} of ${r.normal.length} left the sitemap (${errors} checked, not found)`
          : `${plural(missing.length, "page")} disappeared from the sitemap and ${missing.length === 1 ? "is" : "are"} not found`,
        lines: [...list.map((m) => `${m.url} (HTTP ${m.status})`), ...(more > 0 ? [`…and ${more} more`] : [])],
        accept: "sitemap",
        news: fresh.length > 0,
      } : null, now);

      const domain = site.domain;
      const urls = [...pages.values()];
      if (!r.base || !sameUrls(r.base.data.urls, r.normal)) {
        await saveBaseline(tx, site, "sitemap", { domain, urls: r.normal } satisfies SitemapData, now, { restart: !r.base });
      }
      const same = r.last?.data.urls && sameUrls(r.last.data.urls, urls) && JSON.stringify(r.last.data.missing) === JSON.stringify(missing);
      await saveSnapshot(tx, site, "sitemap", now, {
        ...(!same && { data: { domain, urls, missing } satisfies SitemapSnapshot }),
        summary: { count: urls.length, missingCount: missing.length, missing: [...missing].reverse().slice(0, 50) } satisfies SitemapSummary,
      });
    };
  },
};
