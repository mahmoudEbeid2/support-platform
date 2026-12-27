import { loadPage } from "@/core/html/load";

export interface PageIdea { name: string; url: string }

const bare = (u: URL) => `${u.hostname.replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "").toLowerCase()}`;
const SKIP = /\/(wp-(admin|login|json|content)|cart|checkout|my-account|account|login|register|feed|tag|author|privacy|terms|cookie)|\.(pdf|jpe?g|png|zip|xml)$/i;
const own = (href: string, site: URL): URL | null => {
  try {
    const u = new URL(href, site);
    u.hash = u.search = "";
    return /^https?:$/.test(u.protocol) && u.hostname.replace(/^www\./, "") === site.hostname.replace(/^www\./, "") && !SKIP.test(u.pathname) ? u : null;
  } catch {
    return null;
  }
};
const nameOf = (path: string) => {
  let last = path.split("/").filter(Boolean).at(-1) ?? "";
  try { last = decodeURIComponent(last); } catch { /* As it is. */ }
  const words = last.replace(/\.\w+$/, "").replace(/[-_+]+/g, " ").trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

/** The menu of the homepage, with the names visitors see. */
export function menuPages(html: string, siteUrl: string): PageIdea[] {
  const $ = loadPage(html);
  const site = new URL(siteUrl);
  return $("header a[href], nav a[href], [role=navigation] a[href]").toArray().flatMap((a) => {
    const url = own($(a).attr("href")!, site);
    const name = $(a).text().replace(/\s+/g, " ").trim();
    return url && name && name.length <= 60 ? [{ name, url: url.href }] : [];
  });
}

/** The main pages of a site: the homepage, its menu, then what is at the top of the sitemap. One product and one category stand for all of them. */
export function suggestPages(siteUrl: string, menu: PageIdea[], sitemap: string[]): PageIdea[] {
  const site = new URL(siteUrl);
  const out = new Map<string, PageIdea>([[bare(site), { name: "Home", url: siteUrl }]]);
  const add = (idea: PageIdea) => {
    const key = bare(new URL(idea.url));
    if (!out.has(key)) out.set(key, idea);
  };
  const urls = sitemap.flatMap((u) => own(u, site) ?? []);
  for (const m of menu.slice(0, 25)) add(m);
  for (const [name, path] of [["Category page", /\/(product-category|category|collections)\/[^/]+/], ["Product page", /\/(product|products|shop)\/[^/]+/]] as const) {
    const one = urls.find((u) => path.test(u.pathname));
    if (one) add({ name, url: one.href });
  }
  const top = urls.filter((u) => u.pathname.split("/").filter(Boolean).length === 1 && nameOf(u.pathname));
  // A blog has its posts at the top too. Nobody designs those one by one.
  if (top.length <= 30) for (const u of top) add({ name: nameOf(u.pathname).slice(0, 60), url: u.href });
  return [...out.values()].slice(0, 30);
}
