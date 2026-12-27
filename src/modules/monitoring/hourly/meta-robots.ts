import { loadPage } from "@/core/html/load";

export const hides = (directives: string) => directives.split(",").some((d) => /^(noindex|none)$/i.test(d.trim()));

export function metaHides(html: string) {
  const $ = loadPage(html);
  return $("meta[name]").get().some((el) => /^(robots|googlebot)$/i.test($(el).attr("name")!.trim()) && hides($(el).attr("content") ?? ""));
}
