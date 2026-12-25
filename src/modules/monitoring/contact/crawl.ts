import { setTimeout as sleep } from "node:timers/promises";
import { load } from "cheerio";
import type { Fetcher, FetchResult } from "@/core/http/safe-fetch";
import { wpObject } from "@/core/pages/findings";
import { blockedReason } from "../checks/http";
import { pageKey } from "../hourly/sitemap";
import { collectValues, type ContactData } from "./compare";
import { countryOf, extractContacts } from "./extract";

export const MAX_PAGES = 500;
/** At once, for one site, with a pause after each. We are a guest there. */
const AT_ONCE = 2;
const PAUSE_MS = 300;
const BUDGET_MS = 12 * 60_000;
/** So many failures in a row, and the site has enough of us. */
const GIVE_UP = 8;
const FILE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|xml|mp4|docx?)$/i;
const CONTACT = /contact|kontakt|contacto|iletisim|iletişim|bize-ulas|اتصل|تواصل/i;

const pathOf = (url: string) => {
  const { pathname } = new URL(url);
  try { return decodeURIComponent(pathname); } catch { return pathname; }
};

/** Links to the contact page, by its address or its name. */
export function contactLinks(html: string, home: string): string[] {
  const $ = load(html);
  const here = new URL(home);
  return [...new Set($("a[href]").toArray().flatMap((a) => {
    try {
      const u = new URL($(a).attr("href")!, home);
      u.hash = "";
      return /^https?:$/.test(u.protocol) && u.host === here.host && !FILE.test(u.pathname) && (CONTACT.test(pathOf(u.href)) || (CONTACT.test($(a).text()) && $(a).text().length < 40)) ? [u.href] : [];
    } catch {
      return [];
    }
  }))];
}

/** The homepage, the contact page, then the pages at the top. Products and posts repeat the same header and footer, so they are the ones that are left out of a big site. */
export function pagesToRead(home: string, contact: string[], sitemap: string[]) {
  const host = new URL(home).hostname.replace(/^www\./, "");
  const depth = (url: string) => new URL(url).pathname.split("/").filter(Boolean).length;
  const rest = sitemap.filter((u) => new URL(u).hostname.replace(/^www\./, "") === host && !FILE.test(new URL(u).pathname));
  const order = [home, ...contact, ...rest.filter((u) => CONTACT.test(pathOf(u))), ...rest.sort((a, b) => depth(a) - depth(b))];
  const once = new Map<string, string>();
  for (const u of order) if (!once.has(pageKey(u))) once.set(pageKey(u), u);
  const all = [...once.values()];
  return { urls: all.slice(0, MAX_PAGES), total: all.length };
}

const isHtml = (r: FetchResult) => /html/i.test(r.headers.get("content-type") ?? "text/html");

/** Null when too little could be read to say anything. `last`: pages that fail today keep what they had. */
export async function crawlContacts(home: FetchResult, siteUrl: string, sitemap: string[], o: { get: Fetcher; signal: AbortSignal; pauseMs?: number; last?: ContactData | null }): Promise<ContactData | null> {
  const country = countryOf(new URL(siteUrl).hostname);
  const { urls, total } = pagesToRead(siteUrl, contactLinks(home.body, home.url), sitemap);
  const until = Date.now() + BUDGET_MS;
  const read = new Map<string, FetchResult | null>([[urls[0]!, home]]);
  const pages = new Map<string, Parameters<typeof collectValues>[1][number]>();
  const keep = (url: string, page: FetchResult) => {
    pages.set(url, { url, object: wpObject(page.body, page.url) ?? undefined, found: extractContacts(page.body, country) });
  };
  keep(urls[0]!, home);
  const queue = urls.slice(1);
  let bad = 0;
  await Promise.all(Array.from({ length: AT_ONCE }, async () => {
    for (let url = queue.shift(); url && bad < GIVE_UP && Date.now() < until; url = queue.shift()) {
      try {
        const page = await o.get(url, { signal: o.signal, timeoutMs: 20_000, maxBytes: 2 * 1024 * 1024 });
        // A page that is gone shows nothing. Missing pages have their own check.
        const gone = page.status === 404 || page.status === 410;
        const ok = page.status < 300 && !blockedReason(page);
        read.set(url, ok || gone ? page : null);
        bad = ok || gone ? 0 : bad + 1;
        if (ok && isHtml(page) && new URL(page.url).host.replace(/^www\./, "") === new URL(siteUrl).host.replace(/^www\./, "")) keep(url, page);
      } catch {
        o.signal.throwIfAborted();
        read.set(url, null);
        bad++;
      }
      await sleep(o.pauseMs ?? PAUSE_MS, undefined, { signal: o.signal });
    }
  }));
  const answered = [...read.values()].filter(Boolean).length;
  if (answered < urls.length / 2) return null;
  if (o.last) {
    const old = new Map(o.last.pages.map((p, i) => [p.url, i]));
    for (const url of urls) {
      const i = read.get(url) ? undefined : old.get(url);
      if (i === undefined) continue;
      pages.set(url, { ...o.last.pages[i]!, found: o.last.values.flatMap(({ on, ...v }) => { const at = on.find((x) => x.page === i); return at ? [{ ...v, text: at.text }] : []; }) });
    }
  }
  // In the order they were chosen: the homepage first.
  return collectValues(total, urls.flatMap((u) => pages.get(u) ?? []));
}
