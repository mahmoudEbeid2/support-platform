import { mentionPattern } from "./people-names";

/** The part of Markdown that people use in messages. No HTML: what looks like it is shown as text. */
export type Inline =
  | { t: "text" | "code"; text: string }
  | { t: "bold" | "italic" | "strike"; inside: Inline[] }
  | { t: "link"; href: string; inside: Inline[] }
  | { t: "ticket"; number: number }
  | { t: "mention"; name: string };
export type Block =
  | { t: "p" | "quote"; lines: Inline[][] }
  | { t: "heading"; inside: Inline[] }
  | { t: "code"; text: string }
  | { t: "list"; ordered: boolean; start: number; items: Inline[][] };

/** Web addresses, emails and pages of this app. Never `javascript:`, and never `//evil.com`. */
export const safeHref = (href: string) => (/^(https?:\/\/|mailto:)[^\s]+$/i.test(href) || /^\/(?![/\\])[^\s]*$/.test(href) ? href : null);

const TOKEN = new RegExp(
  [
    "`(?<code>[^`\\n]+)`",
    "\\*\\*(?=\\S)(?<bold>[^\\n]{1,2000}?)\\*\\*(?!\\*)",
    "~~(?=\\S)(?<strike>[^~\\n]+)~~",
    "\\*(?=\\S)(?<star>[^*\\n]+)\\*",
    "(?<![\\p{L}\\p{N}_])_(?=\\S)(?<under>[^_\\n]+)_(?![\\p{L}\\p{N}_])",
    "\\[(?<label>[^\\[\\]\\n]+)\\]\\((?<href>[^()\\s]+)\\)",
    "(?<url>https?://[^\\s<>\"'`]+)",
    "(?<![\\p{L}\\p{N}&/#])#(?<ticket>\\d{1,9})(?![\\p{L}\\p{N}])",
  ].join("|"),
  "gu",
);

function mentions(text: string, names: string[]): Inline[] {
  const pattern = mentionPattern(names);
  if (!pattern) return text ? [{ t: "text", text }] : [];
  const out: Inline[] = [];
  let at = 0;
  for (const m of text.matchAll(pattern)) {
    if (m.index > at) out.push({ t: "text", text: text.slice(at, m.index) });
    out.push({ t: "mention", name: m[1]! });
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push({ t: "text", text: text.slice(at) });
  return out;
}

export function parseInline(text: string, names: string[] = [], depth = 0): Inline[] {
  if (depth > 4) return [{ t: "text", text }];
  const deeper = (s: string) => parseInline(s, names, depth + 1);
  const out: Inline[] = [];
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    const g = m.groups!;
    let [whole, node]: [string, Inline | null] = [m[0], null];
    if (g.code) node = { t: "code", text: g.code };
    else if (g.bold) node = { t: "bold", inside: deeper(g.bold) };
    else if (g.strike) node = { t: "strike", inside: deeper(g.strike) };
    else if (g.star || g.under) node = { t: "italic", inside: deeper((g.star ?? g.under)!) };
    else if (g.ticket) node = { t: "ticket", number: Number(g.ticket) };
    else if (g.href) {
      const href = safeHref(g.href);
      node = href ? { t: "link", href, inside: [{ t: "text", text: g.label! }] } : null;
    } else if (g.url) {
      // "See https://a.com/x." ends before the dot.
      whole = g.url.replace(/[.,;:!?]+$/, "");
      if (whole.endsWith(")") && !whole.includes("(")) whole = whole.slice(0, -1);
      node = { t: "link", href: whole, inside: [{ t: "text", text: whole }] };
    }
    if (!node) continue;
    out.push(...mentions(text.slice(at, m.index), names), node);
    at = m.index + whole.length;
  }
  out.push(...mentions(text.slice(at), names));
  return out;
}

const ITEM = /^\s{0,8}(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/;

export function parseMarkdown(text: string, names: string[] = []): Block[] {
  const lines = text.replace(/\r\n?/g, "\n").split("\n");
  const inline = (s: string) => parseInline(s, names);
  const blocks: Block[] = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    if (/^\s{0,3}```/.test(line)) {
      let end = i + 1;
      while (end < lines.length && !/^\s{0,3}```\s*$/.test(lines[end]!)) end++;
      blocks.push({ t: "code", text: lines.slice(i + 1, end).join("\n") });
      i = end + 1;
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (heading) {
      blocks.push({ t: "heading", inside: inline(heading[1]!) });
      i++;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const quote: Inline[][] = [];
      for (; i < lines.length && /^\s{0,3}>/.test(lines[i]!); i++) quote.push(inline(lines[i]!.replace(/^\s*>\s?/, "")));
      blocks.push({ t: "quote", lines: quote });
      continue;
    }
    const first = line.match(ITEM);
    if (first) {
      const ordered = first[2] !== undefined;
      const items: Inline[][] = [];
      for (let m: RegExpMatchArray | null; i < lines.length && (m = lines[i]!.match(ITEM)) && (m[2] !== undefined) === ordered; i++) items.push(inline(m[3]!));
      blocks.push({ t: "list", ordered, start: Number(first[2] ?? 1), items });
      continue;
    }
    // In a message a new line is a new line.
    const start = i++;
    while (i < lines.length && lines[i]!.trim() && !/^\s{0,3}(```|>|#{1,6}\s)/.test(lines[i]!) && !ITEM.test(lines[i]!)) i++;
    blocks.push({ t: "p", lines: lines.slice(start, i).map(inline) });
  }
  return blocks;
}
