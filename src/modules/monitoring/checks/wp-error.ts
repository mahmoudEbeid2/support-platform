import { load } from "cheerio";
import { fail, pass, type Check } from "./types";

const PHRASES: [RegExp, string][] = [
  [/There has been a critical error/i, "WordPress critical error"],
  [/Error establishing a database connection/i, "WordPress can't connect to its database"],
  [/Briefly unavailable for scheduled maintenance/i, "WordPress is stuck in maintenance mode"],
];
/** "Warning: something in /path/file.php on line 12". */
function findPhpError(text: string) {
  for (const m of text.matchAll(/(Fatal error|Parse error|Warning): /g)) {
    const rest = text.slice(m.index, m.index + 2000);
    const end = rest.match(/\.php\b.*?\bon line \d+/);
    if (end) return { kind: m[1]!, text: rest.slice(0, end.index! + end[0].length) };
  }
  return null;
}
const short = (text: string) => (text.length > 120 ? `${text.slice(0, 119).trimEnd()}…` : text);
/** WordPress error pages hold almost nothing else. */
const SHORT_PAGE = 1500;

/** Null when the page looks fine. */
export function findWpError(html: string): { error: string; details: string; text: string } | null {
  // Parsing is slow, and most pages have none of these.
  if (!/wp-die-message|error-page|critical error|database connection|Briefly unavailable|on line/i.test(html)) return null;
  const $ = load(html);
  // Code samples in an article are not errors of this site.
  $("script, style, noscript, template, pre, code, textarea").remove();
  const text = $("body").text().replace(/\s+/g, " ").trim();

  // The error page of WordPress itself, in any language.
  const page = $("body#error-page, .wp-die-message");
  const message = page.length ? page.first().text().replace(/\s+/g, " ").trim() : "";
  for (const [phrase, error] of PHRASES) {
    // In a long page the phrase may be part of an article.
    const seen = (page.length ? message : "").match(phrase) ?? (text.length < SHORT_PAGE ? text.match(phrase) : null);
    if (seen) return { error, details: error, text: seen[0] };
  }
  if (page.length) return { error: "WordPress error page", details: `WordPress shows an error page: "${message.slice(0, 200)}"`, text: message };

  const php = findPhpError(text);
  return php && { error: `PHP ${php.kind}`, details: `PHP error on the page: "${php.text.slice(0, 300)}"`, text: php.text };
}

export const wpErrorCheck: Check = {
  key: "wp_error",
  async run(_site, ctx) {
    const found = findWpError((await ctx.page()).body);
    return found ? fail(found.error, found.details, { finding: { found: `"${short(found.text)}"`, text: found.text } }) : pass();
  },
};
