/** What WordPress calls the thing behind a page. */
export interface WpObject {
  type: "post" | "term";
  id: number;
  taxonomy?: string;
  /** Where WordPress lives, "https://example.com" or "https://example.com/blog". */
  root: string;
}

/** Something that is wrong on one page of a site. */
export interface PageFinding {
  url: string;
  object?: WpObject;
  /** Short, for people: `info@example.com`, "HTTP 404". */
  found?: string;
  expected?: string;
  /** Exactly as it is written on the page, so the browser can scroll to it. */
  text?: string;
}

/** In a message. The app shows all of them. */
export const PAGES_IN_MESSAGE = 5;
/** Kept for one problem. */
export const MAX_FINDINGS = 500;

/** What an event carries: the first pages, and how many there are. */
export const pagesPayload = (pages: PageFinding[], total = pages.length) => (pages.length ? { pages: pages.slice(0, PAGES_IN_MESSAGE), pagesTotal: total } : {});

const attribute = (tag: string, name: string) => tag.match(new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(1).find((v) => v !== undefined);

/**
 * Where WordPress lives, seen in the address of its API or its own files. Only on
 * the same host: a page must not be able to send our people to another site.
 */
export function wpRoot(html: string, pageUrl: string) {
  const { origin, host } = new URL(pageUrl);
  const api = [...html.matchAll(/<link\b[^>]*>/gi)].map((m) => m[0]).find((tag) => attribute(tag, "rel") === "https://api.w.org/");
  const places = [api && attribute(api, "href")?.match(/^(.*?)\/(?:wp-json\/|\?rest_route=|index\.php\?rest_route=)/)?.[1], html.match(/["'](https?:\/\/[^"'\s]*?)\/wp-includes\//i)?.[1]];
  // The files say more than the API: WordPress can live in another folder than the site.
  for (const place of places.reverse()) {
    if (!place || !URL.canParse(place)) continue;
    const at = new URL(place);
    if (at.host === host) return origin + at.pathname.replace(/\/+$/, "");
  }
  return origin;
}

/** The post, page, product or category of a page, from the classes of its body. Null: not WordPress, or a list without one of its own. */
export function wpObject(html: string, pageUrl: string): WpObject | null {
  const body = html.replace(/<!--[\s\S]*?-->/g, "").match(/<body\b(?:"[^"]*"|'[^']*'|[^>"'])*>/i)?.[0];
  const classes = (body && attribute(body, "class")?.split(/\s+/)) || [];
  const idOf = (pattern: RegExp) => {
    const id = Number(classes.map((c) => c.match(pattern)?.[1]).find(Boolean));
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };
  const post = idOf(/^(?:page-id|postid)-(\d+)$/);
  if (post) return { type: "post", id: post, root: wpRoot(html, pageUrl) };
  const taxonomy = classes.includes("category") ? "category" : classes.includes("tag") ? "post_tag" : classes.find((c) => /^tax-[\w-]+$/.test(c))?.slice(4);
  if (!taxonomy) return null;
  const term = idOf(taxonomy === "category" ? /^category-(\d+)$/ : taxonomy === "post_tag" ? /^tag-(\d+)$/ : /^term-(\d+)$/);
  return term ? { type: "term", id: term, taxonomy, root: wpRoot(html, pageUrl) } : null;
}

/** Opens the editor. WordPress asks for a login first when it has to. */
export const editUrl = ({ type, id, taxonomy, root }: WpObject) =>
  type === "post" ? `${root}/wp-admin/post.php?post=${id}&action=edit` : `${root}/wp-admin/term.php?taxonomy=${encodeURIComponent(taxonomy!)}&tag_ID=${id}`;

/** In a text fragment a dash and a comma mean something. */
const fragment = (text: string) => encodeURIComponent(text).replace(/-/g, "%2D");
const LONG = 80;

/** The page, scrolled to a text on it. Browsers that don't know this just open the page. */
export function textLink(url: string, text?: string) {
  const words = text?.trim().split(/\s+/).filter(Boolean) ?? [];
  if (!words.length || !URL.canParse(url)) return url;
  const whole = words.join(" ");
  // A long text can have a tag in the middle. Its two ends are enough.
  const wanted = whole.length > LONG && words.length >= 8 ? `${fragment(words.slice(0, 4).join(" "))},${fragment(words.slice(-4).join(" "))}` : fragment(whole);
  const at = new URL(url);
  const hash = at.hash || "#";
  at.hash = "";
  return `${at.href.replace(/#$/, "")}${hash}:~:text=${wanted}`;
}

/** "found X, expected Y", or as much of it as is known. */
export const whatWasFound = ({ found, expected }: Pick<PageFinding, "found" | "expected">) =>
  found && expected ? `found ${found}, expected ${expected}` : found ? `found ${found}` : expected ? `${expected} is missing` : "";

/** A page as people know it: "/about-us". The homepage has no path. */
export function pageName(url: string) {
  if (!URL.canParse(url)) return url;
  const { pathname, search } = new URL(url);
  let path = pathname + search;
  try {
    path = decodeURI(path);
  } catch {
    // Not UTF-8. It stays as it is.
  }
  return path === "/" ? "Homepage" : path;
}

export interface ShownPage {
  name: string;
  url: string;
  /** Scrolls to the text. */
  open: string;
  edit?: string;
  note: string;
}
const isWeb = (url: string) => /^https?:\/\//i.test(url);

/** Ready to show. Anything that isn't a web address stays out. */
export const showPages = (pages: PageFinding[]): ShownPage[] =>
  pages.filter((p) => isWeb(p.url)).map((p) => ({ name: pageName(p.url), url: p.url, open: textLink(p.url, p.text), edit: p.object && isWeb(p.object.root) ? editUrl(p.object) : undefined, note: whatWasFound(p) }));
