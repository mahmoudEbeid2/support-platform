import { inPageThread } from "@/core/html/page-thread";
import { fail, pass, type Check } from "./types";
import type { visibleText } from "./visible-text";

const readText = inPageThread<typeof visibleText>("visibleText");

const bare = (host: string) => host.toLowerCase().replace(/^www\./, "");
const squash = (s: string) => s.replace(/\s+/g, " ").trim();

export const redirectCheck: Check = {
  key: "redirect",
  async run(site, ctx) {
    const target = new URL((await ctx.page()).url).hostname;
    const allowed = [site.domain, new URL(site.url).hostname, ...ctx.config.allowedHosts].map(bare);
    return allowed.includes(bare(target)) ? pass(target) : fail(`Redirects to ${target}`, `the site redirects to ${target}`, { finding: { found: `a redirect to ${target}`, expected: site.domain } });
  },
};

export const mustContainCheck: Check = {
  key: "must_contain",
  async run(_site, ctx) {
    const { body } = await ctx.page();
    const wanted = squash(ctx.config.text);
    // The raw HTML first, then the text as a visitor reads it.
    if (squash(body).includes(wanted) || (await readText(body)).includes(wanted)) return pass();
    return fail("Required text is missing", `the text "${wanted}" is not on the homepage`, { finding: { expected: `the text "${wanted}"` } });
  },
};

export const slowCheck: Check = {
  key: "slow",
  async run(_site, ctx) {
    const { ms } = await ctx.page();
    const limit = ctx.config.slowSeconds;
    const took = `${(ms / 1000).toFixed(1)}s`;
    return ms > limit * 1000 ? fail(`Slow: ${took}`, `the homepage took ${took} (limit ${limit}s)`, { ms, finding: { found: `a load time of ${took}`, expected: `under ${limit}s` } }) : pass(took, { ms });
  },
};

/** One hour of runs before we judge, one day in the average. */
export const MIN_SAMPLES = 12;
const WINDOW = 288;
const kb = (bytes: number) => `${(bytes / 1024).toFixed(bytes < 10_240 ? 1 : 0)} KB`;

export const pageSizeCheck: Check = {
  key: "page_size",
  async run(_site, ctx) {
    const size = Buffer.byteLength((await ctx.page()).body);
    const { average = size, samples = 0 } = ctx.previous ?? {};
    const drop = average > 0 ? 100 * (1 - size / average) : 0;
    if (samples >= MIN_SAMPLES && drop >= ctx.config.pageSizeDropPercent) {
      // The average stays as it was: a broken page must not become the normal one.
      return fail(`Page is ${Math.round(drop)}% smaller`, `the homepage is ${kb(size)}, usually ${kb(average)} (${Math.round(drop)}% smaller)`, {
        metrics: { average, samples, size },
        finding: { found: `a page of ${kb(size)}`, expected: `about ${kb(average)}` },
      });
    }
    const n = Math.min(samples + 1, WINDOW);
    return pass(kb(size), { metrics: { average: average + (size - average) / n, samples: n, size } });
  },
};
