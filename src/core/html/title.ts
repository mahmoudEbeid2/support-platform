/** The title of a page as it is written there, with its entities. */
export const pageTitle = (html: string) => html.match(/<title[^>]*>([^<]*)/i)?.[1] ?? "";

/** How the site calls itself: `<meta property="og:site_name" content="…">`, in either order. */
export function ogSiteName(html: string) {
  for (const [tag] of html.slice(0, 500_000).matchAll(/<meta\b[^>]{0,2000}>/gi)) {
    if (!/\b(?:property|name)\s*=\s*["']?og:site_name\b/i.test(tag)) continue;
    const m = tag.match(/\bcontent\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i);
    return m?.[1] ?? m?.[2] ?? m?.[3] ?? "";
  }
  return "";
}
