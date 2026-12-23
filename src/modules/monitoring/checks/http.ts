import { describeError, type FetchResult } from "@/core/http/safe-fetch";
import { blocked, fail, pass, type Check } from "./types";

const REASONS: Record<string, string> = {
  ENOTFOUND: "the domain does not resolve",
  EAI_AGAIN: "the DNS lookup failed",
  ECONNREFUSED: "the server refused the connection",
  ECONNRESET: "the server closed the connection",
  UND_ERR_SOCKET: "the server closed the connection",
  EHOSTUNREACH: "the server is not reachable",
  ENETUNREACH: "the server is not reachable",
  ETIMEDOUT: "timeout while connecting",
  UND_ERR_CONNECT_TIMEOUT: "timeout while connecting",
  CERT_HAS_EXPIRED: "the SSL certificate has expired",
  ERR_TLS_CERT_ALTNAME_INVALID: "the SSL certificate belongs to another domain",
  DEPTH_ZERO_SELF_SIGNED_CERT: "the SSL certificate is self-signed",
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: "the SSL certificate chain is incomplete",
};

function explain(err: unknown, timeoutSeconds: number) {
  const text = describeError(err);
  if (text === "Timed out") return `timeout after ${timeoutSeconds}s`;
  return REASONS[text.match(/^([A-Z_]+):/)?.[1] ?? ""] ?? text;
}

/** Why the answer says nothing about the site itself, or null. */
export function blockedReason(res: FetchResult): string | null {
  if (res.headers.get("cf-mitigated") === "challenge") return "Cloudflare challenge page";
  // Challenge scripts are also added to normal pages, so go by the title.
  if (/<title>\s*(Just a moment\.\.\.|Attention Required! \| Cloudflare)/i.test(res.body)) return "Cloudflare challenge page";
  if (res.status === 403 || res.status === 429) return `HTTP ${res.status}`;
  return null;
}

export const httpCheck: Check = {
  key: "http",
  async run(_site, ctx) {
    let page;
    try {
      page = await ctx.page();
    } catch (err) {
      // A stopping worker says nothing about the site.
      ctx.signal.throwIfAborted();
      const reason = explain(err, ctx.config.timeoutSeconds);
      return fail(reason);
    }
    const seen = { httpStatus: page.status, ms: page.ms };
    const reason = blockedReason(page);
    if (reason) {
      return blocked(reason, `The site blocks our requests (${reason}). Allow our User-Agent in its firewall or Cloudflare.`, seen);
    }
    if (page.status >= 400) {
      return fail(`HTTP ${page.status}`, page.status >= 500 ? `server error (HTTP ${page.status})` : `the homepage returned HTTP ${page.status}`, seen);
    }
    return pass(`HTTP ${page.status}`, seen);
  },
};
