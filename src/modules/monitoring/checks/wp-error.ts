import { inPageThread } from "@/core/html/page-thread";
import type { findWpError } from "./find-wp-error";
import { fail, pass, type Check } from "./types";

const short = (text: string) => (text.length > 120 ? `${text.slice(0, 119).trimEnd()}…` : text);
/** Parsing is slow, and most pages have none of these. */
const HINT = /wp-die-message|error-page|critical error|database connection|Briefly unavailable|on line/i;
const readError = inPageThread<typeof findWpError>("findWpError");

export const wpErrorCheck: Check = {
  key: "wp_error",
  async run(_site, ctx) {
    const { body } = await ctx.page();
    const found = HINT.test(body) ? await readError(body) : null;
    return found ? fail(found.error, found.details, { finding: { found: `"${short(found.text)}"`, text: found.text } }) : pass();
  },
};
