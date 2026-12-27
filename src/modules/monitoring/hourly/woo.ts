import { setTimeout as sleep } from "node:timers/promises";
import { z } from "zod";
import { db } from "@/core/db/client";
import { isSilent } from "@/core/events/silent";
import { describeError, type Fetcher } from "@/core/http/safe-fetch";
import { inPageThread } from "@/core/html/page-thread";
import { readOr } from "@/core/html/unreadable";
import type { PageFinding, wpRoot } from "@/core/pages/findings";
import { decodeEntities } from "@/core/sites/discovery";
import { isStale, readBaseline, readSnapshot, saveBaseline, saveSnapshot, syncProblem } from "../problems";
import type { HourlyCheck } from "./types";

const PER_PAGE = 100;
const MAX_PAGES = 30;

export interface Category {
  id: number;
  name: string;
  count: number;
  /** Its page in the shop. */
  url?: string;
}
/** Baseline and snapshot. */
export interface WooData {
  domain: string;
  total: number | null;
  categories: Category[];
}
export interface WooSummary {
  total: number | null;
  available: boolean;
  reason?: string;
  /** Categories in the open alert. */
  dropped: number[];
}

/** The Store API gave no usable answer. */
export class StoreApiError extends Error {}

const categoryList = z.array(z.object({ id: z.number(), name: z.string(), count: z.number(), permalink: z.string().regex(/^https?:\/\//).optional().catch(undefined) }));

/** Public data only, no key needed. Categories without products are not in the answer. */
export async function readStore(origin: string, get: Fetcher, signal: AbortSignal): Promise<Omit<WooData, "domain">> {
  const ask = async (path: string) => {
    const res = await get(`${origin}/wp-json/wc/store/v1/${path}`, { signal, timeoutMs: 30_000 }).catch((err) => {
      signal.throwIfAborted();
      throw new StoreApiError(describeError(err));
    });
    if (res.status !== 200) throw new StoreApiError(`HTTP ${res.status}`);
    try {
      return { headers: res.headers, json: JSON.parse(res.body.replace(/^\uFEFF/, "")) as unknown };
    } catch {
      throw new StoreApiError("the answer is not JSON");
    }
  };
  const categories = new Map<number, Category>();
  for (let page = 1; page <= MAX_PAGES; page++) {
    const { json } = await ask(`products/categories?per_page=${PER_PAGE}&page=${page}`);
    const parsed = categoryList.safeParse(json);
    if (!parsed.success) throw new StoreApiError("the answer is not a list of categories");
    const before = categories.size;
    for (const c of parsed.data) categories.set(c.id, { id: c.id, name: decodeEntities(c.name), count: c.count, ...(c.permalink && { url: c.permalink }) });
    // Older versions ignore `per_page` and send everything each time.
    if (parsed.data.length < PER_PAGE || categories.size === before) break;
  }
  const { headers, json } = await ask("products?per_page=1");
  if (!Array.isArray(json)) throw new StoreApiError("the answer is not a list of products");
  const total = headers.get("x-wp-total");
  return { total: total && /^\d+$/.test(total) ? Number(total) : null, categories: [...categories.values()] };
}

export interface Drop {
  id: number;
  name: string;
  from: number;
  /** Null when the category is gone. */
  to: number | null;
  url?: string;
}
/** A big enough loss, or a category with nothing left. */
export function findDrops(normal: Category[], now: Category[], percent: number, minDrop: number): Drop[] {
  return normal.flatMap((c) => {
    const current = now.find((x) => x.id === c.id);
    const to = current?.count ?? null;
    const url = current?.url ?? c.url;
    const lost = c.count - (to ?? 0);
    return c.count > 0 && (!to || (lost >= minDrop && (lost / c.count) * 100 > percent)) ? [{ id: c.id, name: c.name, from: c.count, to, ...(url && { url }) }] : [];
  });
}

const readRoot = inPageThread<typeof wpRoot>("wpRoot");

export const wooCheck: HourlyCheck = {
  key: "woo",
  kinds: ["woo", "woo_api"],
  async collect(site, { get, home, signal, config, confirmDelayMs }) {
    const page = await home();
    if (!page) return null;
    const { origin } = new URL(site.url);
    const root = await readOr(readRoot(page.body, site.url), origin);
    const stored = await readBaseline<WooData>(db, site.id, "woo");
    const base = stored?.data.domain === site.domain ? stored : null;
    const last = await readSnapshot<WooData, WooSummary>(db, site.id, "woo");
    const attempt = async () => {
      try {
        const store = await readStore(origin, get, signal);
        return { store, drops: base ? findDrops(base.data.categories, store.categories, config.wooDropPercent, config.wooMinDrop) : [] };
      } catch (err) {
        if (err instanceof StoreApiError) return { reason: err.message };
        throw err;
      }
    };
    let seen = await attempt();
    // A second look before bad news, e.g. in the middle of an import.
    if (seen.reason !== undefined || seen.drops.length) {
      await sleep(confirmDelayMs, undefined, { signal });
      seen = await attempt();
    }
    // The next normal run has to find these as new, or nobody hears about them.
    if (isSilent() && seen.drops?.length) return null;
    return async (tx, now) => {
      if (await isStale(tx, site.id, "woo", stored, last)) return;
      if (seen.reason !== undefined) {
        // Shops that never had it open are simply not available to us.
        if (base) {
          await syncProblem(tx, site, "woo_api", {
            cause: `the product list stopped answering: ${seen.reason}`,
            lines: ["Product counts are not checked until the WooCommerce Store API works again."],
          }, now);
        }
        const summary: WooSummary = { total: null, dropped: [], ...last?.summary, available: false, reason: seen.reason };
        await saveSnapshot(tx, site, "woo", now, { summary });
        return;
      }
      const { store, drops } = seen;
      await syncProblem(tx, site, "woo_api", null, now);
      const known = last?.summary.dropped ?? [];
      const describe = (d: Drop) => `${d.name}: ${d.from} → ${d.to === null ? "gone or empty" : `${d.to} products`}`;
      await syncProblem(tx, site, "woo", drops.length ? {
        cause: drops.length === 1
          ? `products disappeared from ${describe(drops[0]!)}`
          : `products disappeared from ${drops.length} categories`,
        lines: [
          ...drops.slice(0, 20).map(describe),
          ...(drops.length > 20 ? [`…and ${drops.length - 20} more`] : []),
          ...(store.total !== null ? [`Products in the shop now: ${store.total}${base?.data.total ? ` (normal: ${base.data.total})` : ""}`] : []),
        ],
        pages: drops.flatMap((d): PageFinding[] => (d.url ? [{ url: d.url, object: { type: "term", id: d.id, taxonomy: "product_cat", root }, found: d.to === null ? "no products" : `${d.to} products`, expected: String(d.from) }] : [])),
        accept: "woo",
        news: drops.some((d) => !known.includes(d.id)),
      } : null, now);
      // The normal state only grows by itself. That way a slow decline adds up, and is noticed.
      const categories = new Map(store.categories.map((c) => [c.id, c]));
      for (const c of base?.data.categories ?? []) {
        const current = categories.get(c.id);
        if (!current || current.count < c.count) categories.set(c.id, { ...c, ...(current && { name: current.name, ...(current.url && { url: current.url }) }) });
      }
      const normal: WooData = {
        domain: site.domain,
        total: Math.max(store.total ?? 0, base?.data.total ?? 0) || null,
        categories: [...categories.values()].sort((a, b) => a.id - b.id),
      };
      if (JSON.stringify(normal) !== JSON.stringify(base?.data)) await saveBaseline(tx, site, "woo", normal, now, { restart: !base });
      await saveSnapshot(tx, site, "woo", now, {
        data: { domain: site.domain, ...store } satisfies WooData,
        summary: { total: store.total, available: true, dropped: drops.map((d) => d.id) } satisfies WooSummary,
      });
    };
  },
};
