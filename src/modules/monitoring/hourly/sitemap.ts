import { setTimeout as sleep } from "node:timers/promises";
import { and, eq, isNull } from "drizzle-orm";
import pLimit from "p-limit";
import { db } from "@/core/db/client";
import { isSilent } from "@/core/events/silent";
import { describeError, type Fetcher } from "@/core/http/safe-fetch";
import { MAX_FINDINGS, type PageFinding } from "@/core/pages/findings";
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
  /** Still in the sitemap. */
  listed?: boolean;
}
/** The baseline. The snapshot has the same, plus the pages that are missing now. */
export interface SitemapData {
  domain: string;
  urls: string[];
  /** Listed pages that are not found, and that someone accepted. */
  accepted?: string[];
}
export interface SitemapSnapshot extends SitemapData {
  missing: Missing[];
}
export interface SitemapSummary {
  count: number;
  missingCount: number;
  missing: Missing[];
  many?: boolean;
  /** The last listed page we asked for. The next run goes on after it. */
  cursor?: string;
}

/** "Intentional change": the current pages, without alerts for the listed ones that are known to fail. */
export function acceptSitemap(old: object | undefined, seen: object): SitemapData {
  const { domain, urls, missing } = seen as SitemapSnapshot;
  const accepted = [...((old as SitemapData | undefined)?.accepted ?? []), ...missing.filter((m) => m.listed).map((m) => m.url)];
  return { domain, urls, ...(accepted.length && { accepted: [...new Set(accepted)] }) };
}

/** The next `size` pages after the cursor. Sorted, so new pages don't disturb the turn. */
export function nextSample(keys: string[], cursor: string | undefined, size: number) {
  const sorted = [...keys].sort();
  const start = cursor === undefined ? 0 : sorted.findIndex((k) => k > cursor);
  return [...sorted.slice(Math.max(start, 0)), ...sorted.slice(0, Math.max(start, 0))].slice(0, size);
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
  const known = base && last?.data.missing ? last.data.missing : [];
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

  // Use the rest of the budget to see if known ones came back: first those that are in the sitemap again, then those we know least about.
  const isListed = (m: Missing) => pages.has(pageKey(m.url));
  const returned = (m: Missing) => isListed(m) && !m.listed;
  const again = [...known]
    .sort((a, b) => Number(returned(b)) - Number(returned(a)) || Number(a.status !== null) - Number(b.status !== null))
    .slice(0, MAX_CHECKED - checked.length);
  const second = new Map((await ask(again.map((m) => m.url))).map((c) => [c.url, c.status]));
  // Being in the sitemap again is good news, unless the page itself says no.
  const isBack = (m: Missing) => second.get(m.url) === 200 || (returned(m) && !second.get(m.url));
  const back = known.filter(isBack).map((m) => m.url);
  const kept = known.filter((m) => !isBack(m)).map((m) => ({ url: m.url, status: second.get(m.url) ?? m.status, listed: isListed(m) }));

  // Some of the pages that are still listed, in turn. They can fail without leaving the sitemap.
  const sample = nextSample([...pages.keys()].filter((key) => !knownKeys.has(key)), last?.summary.cursor, ctx.config.sitemapSample);
  const answers = await ask(sample.map((key) => pages.get(key)!));
  const works = new Set(answers.filter((c) => c.status === 200).map((c) => pageKey(c.url)));
  const accepted = (base?.data.accepted ?? []).filter((url) => pages.has(pageKey(url)) && !works.has(pageKey(url)));
  const ignored = new Set(accepted.map(pageKey));
  const failing: Missing[] = answers
    .filter((c) => c.status !== null && c.status !== 200 && !ignored.has(pageKey(c.url)))
    .map((c) => ({ ...c, listed: true }));

  // Those we just asked for go last, so the next run asks for others.
  const missing = [...kept.filter((m) => !second.has(m.url)), ...kept.filter((m) => second.has(m.url)), ...fresh, ...failing];
  const wasMany = known.length > 0 && last?.summary.many === true;
  // One run sees only a few listed pages. When too many of those fail, it's one big problem, and it stays one until most are back.
  const many =
    isMany(missing.length) ||
    (failing.length >= 5 && (failing.length / answers.length) * 100 > ctx.config.manyPagesPercent) ||
    (wasMany && missing.filter((m) => m.listed).length >= 5);

  // Pages that still work were only taken out of the sitemap. That's a normal change.
  for (const url of [...alive, ...back]) normal.delete(pageKey(url));
  for (const [key, url] of pages) normal.set(key, url);
  return {
    stored, base, last, missing, many, accepted,
    fresh: [...fresh, ...failing],
    // The next runs of a big problem find more of the same. Nobody needs an alert every hour for that.
    news: fresh.length > 0 || (failing.length > 0 && !(many && wasMany)),
    cursor: sample.at(-1) ?? last?.summary.cursor,
    normal: [...normal.values()],
  };
}

function describe(missing: Missing[], many: boolean, total: number) {
  const n = missing.length;
  const listed = missing.filter((m) => m.listed).length;
  const errors = missing.filter((m) => m.status !== null).length;
  if (many) {
    return listed
      ? `many pages are not found: ${n} of ${total} so far, ${listed} of them still in the sitemap`
      : `many pages disappeared: ${n} of ${total} left the sitemap (${errors} checked, not found)`;
  }
  const be = n === 1 ? "is" : "are";
  if (!listed) return `${plural(n, "page")} disappeared from the sitemap and ${be} not found`;
  if (listed === n) return `${plural(n, "page")} in the sitemap ${be} not found`;
  return `${n} pages are not found: ${n - listed} disappeared from the sitemap, ${listed} still in it`;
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
      // Normally it is a problem of its own. In a first look it is the answer.
      if (!(err instanceof SitemapError) || isSilent()) throw err;
      return async (tx, now) => {
        // The baseline stays, and no page is called missing because of this.
        await syncProblem(tx, site, "sitemap_broken", {
          cause: `the sitemap is broken: ${err.message}`,
          lines: ["Google can't read it either. Missing pages are not checked until it works again."],
        }, now);
      };
    }
    const r = await compare(site, pages, ctx, signal);
    // The next normal run has to find these as new, or nobody hears about them.
    if (isSilent() && r.base && r.news) return null;
    return async (tx, now) => {
      if (await isStale(tx, site.id, "sitemap", r.stored, r.last)) return;
      if (!site.sitemapUrl) await tx.update(sites).set({ sitemapUrl: url }).where(and(eq(sites.id, site.id), isNull(sites.sitemapUrl)));
      await syncProblem(tx, site, "sitemap_broken", null, now);

      const { missing, fresh, many, accepted } = r;
      // New ones first, and those we asked for before the rest.
      const isNew = new Set(fresh.map((m) => m.url));
      const findings = [...missing].sort((a, b) => Number(isNew.has(b.url)) - Number(isNew.has(a.url)) || Number(b.status !== null) - Number(a.status !== null))
        .slice(0, MAX_FINDINGS).map((m): PageFinding => ({ url: m.url, ...(m.status && { found: `HTTP ${m.status}` }) }));
      await syncProblem(tx, site, "sitemap_pages", missing.length ? {
        many,
        cause: describe(missing, many, r.normal.length),
        pages: findings, pagesTotal: missing.length,
        accept: "sitemap",
        news: r.news,
      } : null, now);

      const domain = site.domain;
      const urls = [...pages.values()];
      if (!r.base || !sameUrls(r.base.data.urls, r.normal) || (r.base.data.accepted?.length ?? 0) !== accepted.length) {
        await saveBaseline(tx, site, "sitemap", { domain, urls: r.normal, ...(accepted.length && { accepted }) } satisfies SitemapData, now, { restart: !r.base });
      }
      const same = r.last?.data.urls && sameUrls(r.last.data.urls, urls) && JSON.stringify(r.last.data.missing) === JSON.stringify(missing);
      await saveSnapshot(tx, site, "sitemap", now, {
        ...(!same && { data: { domain, urls, missing } satisfies SitemapSnapshot }),
        summary: { count: urls.length, missingCount: missing.length, missing: [...missing].reverse().slice(0, 50), many, cursor: r.cursor } satisfies SitemapSummary,
      });
    };
  },
};
