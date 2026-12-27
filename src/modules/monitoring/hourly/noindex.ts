import { inPageThread } from "@/core/html/page-thread";
import { PageUnreadable, readOr } from "@/core/html/unreadable";
import type { FetchResult } from "@/core/http/safe-fetch";
import type { PageFinding, wpObject } from "@/core/pages/findings";
import { saveSnapshot, syncProblem } from "../problems";
import { hides, type metaHides } from "./meta-robots";
import type { HourlyCheck } from "./types";

const readMeta = inPageThread<typeof metaHides>("metaHides");
const readObject = inPageThread<typeof wpObject>("wpObject");

/** `X-Robots-Tag: noindex` or `googlebot: noindex`. Other bots don't matter. */
export function headerHides(value: string | null) {
  let bot = "";
  for (const part of (value ?? "").split(",")) {
    const named = part.match(/^\s*([\w-]+)\s*:\s*(.*)$/);
    // `max-snippet: 50` is a directive, not a bot.
    if (named && !/^(max-|unavailable_after)/i.test(named[1]!)) bot = named[1]!.toLowerCase();
    if ((!bot || bot === "googlebot") && hides(named ? named[2]! : part)) return true;
  }
  return false;
}

/** The whole site is closed: `Disallow: /` for Google, or for everyone when Google has no rules of its own. */
export function robotsBlocksAll(txt: string) {
  const groups = new Map<string, string[]>();
  let agents: string[] = [];
  let inRules = false;
  for (const raw of txt.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const m = raw.replace(/#.*/, "").match(/^\s*(user-agent|allow|disallow)\s*:\s*(.*?)\s*$/i);
    if (!m) continue;
    const field = m[1]!.toLowerCase();
    if (field === "user-agent") {
      if (inRules) agents = [];
      inRules = false;
      agents.push(m[2]!.toLowerCase());
      groups.set(agents.at(-1)!, groups.get(agents.at(-1)!) ?? []);
    } else {
      inRules = true;
      for (const a of agents) groups.get(a)!.push(`${field} ${m[2]}`);
    }
  }
  const rules = groups.get("googlebot") ?? groups.get("*") ?? [];
  const has = (field: string) => rules.some((r) => r === `${field} /` || r === `${field} /*`);
  return has("disallow") && !has("allow");
}

export interface NoindexSummary {
  hidden: string[];
}

export const noindexCheck: HourlyCheck = {
  key: "noindex",
  kinds: ["noindex"],
  async collect(site, { home, get, signal }) {
    const page = await home();
    if (!page) return null;
    const robots: FetchResult | null = await get(`${new URL(site.url).origin}/robots.txt`, { signal }).catch(() => {
      signal.throwIfAborted();
      return null;
    });
    const hidden: string[] = [];
    const pages: PageFinding[] = [];
    const homepage = async (found: string) => pages.push({ url: site.url, object: (await readOr(readObject(page.body, site.url), null)) ?? undefined, found });
    const meta = await readMeta(page.body).catch((err: unknown) => {
      if (err instanceof PageUnreadable) return err;
      throw err;
    });
    if (meta === true) {
      hidden.push("a noindex meta tag on the homepage");
      await homepage('<meta name="robots" content="noindex">');
    }
    if (headerHides(page.headers.get("x-robots-tag"))) {
      hidden.push("an X-Robots-Tag: noindex header on the homepage");
      await homepage("the header X-Robots-Tag: noindex");
    }
    if (robots?.status === 200 && robotsBlocksAll(robots.body)) {
      hidden.push("Disallow: / in robots.txt");
      pages.push({ url: `${new URL(site.url).origin}/robots.txt`, found: "Disallow: /", text: "Disallow: /" });
    }
    // The others can still say that it is hidden, but not that it isn't.
    if (!hidden.length && meta instanceof PageUnreadable) throw meta;
    // Without an answer we can't say that robots.txt is fine again.
    const unsure = !hidden.length && (!robots || robots.status === 429 || robots.status === 403 || robots.status >= 500);
    return async (tx, now) => {
      if (unsure) return;
      await syncProblem(tx, site, "noindex", hidden.length ? {
        cause: `the site is hidden from Google: ${hidden.join(", and ")}`,
        lines: ["It drops out of the search results while this stays. In WordPress, look at Settings → Reading → Search engine visibility."],
        pages,
      } : null, now);
      await saveSnapshot(tx, site, "noindex", now, { summary: { hidden } satisfies NoindexSummary });
    };
  },
};
