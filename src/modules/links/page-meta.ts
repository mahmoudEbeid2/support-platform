import { loadPage } from "@/core/html/load";

/** What a page calls itself and the picture it wants to be shown with, as they are written there. */
export function pageMeta(html: string) {
  const $ = loadPage(html);
  const meta = (name: string) => $(`meta[property="${name}"], meta[name="${name}"]`).first().attr("content");
  return { title: meta("og:title") ?? meta("twitter:title") ?? $("title").first().text(), image: meta("og:image") ?? meta("twitter:image") };
}
