import { load, type CheerioAPI } from "cheerio";
import { Parser } from "parse5";
import { adapter, type Htmlparser2TreeAdapterMap } from "parse5-htmlparser2-tree-adapter";
import { PageUnreadable } from "./unreadable";

/** Chrome doesn't nest deeper either. Real pages stay far below 100. */
export const MAX_DEPTH = 512;

/**
 * `load` of cheerio for a page of someone else. Stops in the middle of the parsing when the
 * page is nested too deeply, because everything that walks through such a tree is slow or
 * overflows the stack. The parser itself counts: tags that are never closed, or that it
 * opens again by itself, can't be counted in the text.
 *
 * Only call this in the page thread, see `inPageThread`.
 */
export function loadPage(html: string): CheerioAPI {
  const parser: Parser<Htmlparser2TreeAdapterMap> = new Parser<Htmlparser2TreeAdapterMap>({
    treeAdapter: {
      ...adapter,
      onItemPush() {
        if (parser.openElements.depth > MAX_DEPTH) throw new PageUnreadable("its tags are nested too deeply");
      },
    },
  });
  parser.tokenizer.write(html, true);
  return load(parser.document as unknown as Parameters<typeof load>[0]);
}
