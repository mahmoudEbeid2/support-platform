import { loadPage } from "@/core/html/load";

/** Shown at 24 px at most, so this is sharp on every screen. */
const ENOUGH = 48;

/** Where the icon can be, the best first: what the page names, then the usual place. */
export function iconUrls(html: string, pageUrl: string): string[] {
  const $ = loadPage(html);
  const found = $("link[rel][href]").toArray().flatMap((el) => {
    const rel = ($(el).attr("rel") ?? "").toLowerCase().split(/\s+/);
    const touch = rel.includes("apple-touch-icon");
    if (!touch && !rel.includes("icon")) return [];
    let url: URL;
    try {
      url = new URL($(el).attr("href")!.trim(), pageUrl);
    } catch {
      return [];
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return [];
    const sizes = ($(el).attr("sizes") ?? "").toLowerCase();
    const size = sizes === "any" ? ENOUGH : Math.max(0, ...[...sizes.matchAll(/(\d+)x\d+/g)].map((m) => Number(m[1]))) || (touch ? 180 : 16);
    return [{ url: url.href, size }];
  });
  // The smallest one that is sharp enough. Without one, the largest.
  found.sort((a, b) => Number(b.size >= ENOUGH) - Number(a.size >= ENOUGH) || (a.size >= ENOUGH ? a.size - b.size : b.size - a.size));
  return [...new Set([...found.map((f) => f.url).slice(0, 4), new URL("/favicon.ico", pageUrl).href])];
}
