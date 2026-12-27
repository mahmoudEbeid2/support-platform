const MAX_PLUGINS = 40;
export const VERSION = /^\d+(\.\d+){1,3}$/;

/** The version of WordPress and the folders of its plugins and themes, as far as the homepage gives them away. */
export function seenInPage(html: string, pageUrl: string) {
  const core = html.match(/<meta[^>]+name=["']generator["'][^>]+content=["']WordPress ([\d.]+)["']/i)?.[1] ?? html.match(/\/wp-includes\/css\/dist\/block-library\/style(?:\.min)?\.css\?ver=([\d.]+)["'&]/)?.[1] ?? null;
  const { host } = new URL(pageUrl);
  const folders = new Map<string, string>();
  // In scripts the slashes are escaped.
  const text = html.replaceAll("\\/", "/");
  for (const m of text.matchAll(/\/wp-content\/((?:plugins|themes)\/[\w-][\w.-]*)\//g)) {
    const start = text.slice(Math.max(0, m.index - 300), m.index).match(/[^\s"'()<>,=]*$/)![0];
    const href = `${start}/wp-content/${m[1]}/`;
    if (!URL.canParse(href, pageUrl)) continue;
    const at = new URL(href, pageUrl);
    // Files on a CDN are copies. We only ask the site itself.
    if (at.host === host) folders.set(m[1]!, `${new URL(pageUrl).origin}${at.pathname}`);
  }
  return { core: core && VERSION.test(core) ? core : null, folders: [...folders].slice(0, MAX_PLUGINS) };
}
