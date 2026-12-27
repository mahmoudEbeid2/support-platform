import { setTimeout as sleep } from "node:timers/promises";
import { inPageThread } from "@/core/html/page-thread";
import { PageUnreadable, readOr } from "@/core/html/unreadable";
import type { Fetcher, FetchResult } from "@/core/http/safe-fetch";
import { blockedReason } from "../checks/http";
import { pageKey } from "../hourly/sitemap";
import { collectValues, type ContactData } from "./compare";
import { CONTACT, FILE, pathOf, type contactLinks } from "./contact-links";
import { countryOf } from "./extract";
import type { readContactPage } from "./read-page";

export const MAX_PAGES = 500;
/** At once, for one site, with a pause after each. We are a guest there. */
const AT_ONCE = 2;
const PAUSE_MS = 300;
const BUDGET_MS = 12 * 60_000;
/** So many failures in a row, and the site has enough of us. */
const GIVE_UP = 8;
const readLinks = inPageThread<typeof contactLinks>("contactLinks");
const readPage = inPageThread<typeof readContactPage>("readContactPage");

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

/** Null when too little could be read to say anything. `last`: pages that fail today keep what they had. `onUnreadable`: a page that answered, but that we can't look into. It counts as one that failed. */
export async function crawlContacts(home: FetchResult, siteUrl: string, sitemap: string[], o: { get: Fetcher; signal: AbortSignal; pauseMs?: number; last?: ContactData | null; onUnreadable?(url: string, err: PageUnreadable): void }): Promise<ContactData | null> {
  const country = countryOf(new URL(siteUrl).hostname);
  const { urls, total } = pagesToRead(siteUrl, await readOr(readLinks(home.body, home.url), []), sitemap);
  const until = Date.now() + BUDGET_MS;
  const read = new Map<string, FetchResult | null>([[urls[0]!, home]]);
  const pages = new Map<string, Parameters<typeof collectValues>[1][number]>();
  const keep = async (url: string, page: FetchResult) => {
    try {
      pages.set(url, { url, ...(await readPage(page.body, page.url, country)) });
    } catch (err) {
      if (!(err instanceof PageUnreadable)) throw err;
      read.set(url, null);
      o.onUnreadable?.(url, err);
    }
  };
  await keep(urls[0]!, home);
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
        if (ok && isHtml(page) && new URL(page.url).host.replace(/^www\./, "") === new URL(siteUrl).host.replace(/^www\./, "")) await keep(url, page);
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
