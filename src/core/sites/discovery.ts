import { connect } from "node:tls";
import { inPageThread } from "@/core/html/page-thread";
import type { ogSiteName, pageTitle } from "@/core/html/title";
import { readOr } from "@/core/html/unreadable";
import { describeError, safeFetch, safeLookup, type Fetcher } from "@/core/http/safe-fetch";
import { parseDomain } from "./domain";

const readTitle = inPageThread<typeof pageTitle>("pageTitle");
const readSiteName = inPageThread<typeof ogSiteName>("ogSiteName");

export interface Discovery {
  at: string;
  reachable: boolean;
  httpStatus: number | null;
  url: string;
  finalHost: string | null;
  title: string | null;
  /** How the site calls itself. Not there: found by a release that didn't look. */
  siteName?: string | null;
  platform: "wordpress" | "other" | null;
  hasWoocommerce: boolean;
  sitemapUrl: string | null;
  domainExpiresAt: string | null;
  sslValidTo: string | null;
  /** Things the user should know while reviewing. */
  warnings: string[];
}

const looksLikeSitemap = (status: number, body: string) =>
  status === 200 && /<(urlset|sitemapindex)[\s>]/i.test(body.slice(0, 5000));

/** Where the sitemap is: robots.txt first, then the usual names. */
export async function findSitemap(origin: string, get: Fetcher) {
  const candidates: string[] = [];
  const robots = await get(`${origin}/robots.txt`).catch(() => null);
  if (robots?.status === 200) {
    for (const m of robots.body.matchAll(/^[ \t]*sitemap:[ \t]*(\S+)/gim)) {
      try {
        candidates.push(new URL(m[1]!, origin).href);
      } catch {
        // A broken line in robots.txt is not our problem.
      }
    }
  }
  for (const name of ["wp-sitemap.xml", "sitemap_index.xml", "sitemap.xml", "product-sitemap.xml"]) {
    candidates.push(`${origin}/${name}`);
  }
  for (const url of [...new Set(candidates)].slice(0, 10)) {
    const res = await get(url, { maxBytes: 64 * 1024 }).catch(() => null);
    if (res && looksLikeSitemap(res.status, res.body)) return url;
  }
  return null;
}

async function findPlatform(origin: string, get: Fetcher) {
  const res = await get(`${origin}/wp-json/`).catch(() => null);
  if (res?.status !== 200) return null;
  try {
    const json = JSON.parse(res.body.replace(/^\uFEFF/, "")) as { namespaces?: unknown };
    if (!Array.isArray(json.namespaces)) return null;
    return { woo: json.namespaces.some((n) => typeof n === "string" && /^wc\/store(\/|$)/.test(n)) };
  } catch {
    return null;
  }
}

/** .com/.net only for now; .tr and .my need WHOIS parsers (renewals phase). */
async function findDomainExpiry(registrable: string, get: Fetcher) {
  const tld = registrable.split(".").at(-1);
  if (tld !== "com" && tld !== "net") return null;
  try {
    const res = await get(`https://rdap.verisign.com/${tld}/v1/domain/${registrable}`);
    const json = JSON.parse(res.body) as { events?: { eventAction: string; eventDate: string }[] };
    const date = new Date(json.events?.find((e) => e.eventAction === "expiration")?.eventDate ?? "");
    return Number.isNaN(date.getTime()) ? null : date.toISOString();
  } catch {
    return null;
  }
}

export function findSslExpiry(host: string): Promise<string | null> {
  return new Promise((resolve) => {
    // Read the date even when the certificate is invalid; nothing is sent.
    const socket = connect({ host, port: 443, servername: host, lookup: safeLookup, rejectUnauthorized: false, timeout: 10_000 });
    const done = (v: string | null) => {
      socket.destroy();
      resolve(v);
    };
    socket.once("secureConnect", () => {
      const date = new Date(socket.getPeerCertificate().valid_to);
      done(Number.isNaN(date.getTime()) ? null : date.toISOString());
    });
    socket.once("error", () => done(null));
    socket.once("timeout", () => done(null));
  });
}

export const decodeEntities = (s: string) =>
  s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(Math.min(parseInt(h, 16), 0x10ffff)))
    .replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(Math.min(Number(d), 0x10ffff)))
    .replace(/&quot;/g, '"').replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

const cleanText = (s: string) => decodeEntities(s).trim().slice(0, 200) || null;
export const findSiteName = async (html: string) => cleanText(await readOr(readSiteName(html), ""));

export async function discoverSite(
  input: string,
  deps: { get?: Fetcher; sslExpiry?: typeof findSslExpiry } = {},
): Promise<Discovery> {
  const get = deps.get ?? safeFetch;
  const sslExpiry = deps.sslExpiry ?? findSslExpiry;
  const { domain, registrableDomain } = parseDomain(input);
  const out: Discovery = {
    at: new Date().toISOString(),
    reachable: false,
    httpStatus: null,
    url: `https://${domain}/`,
    finalHost: null,
    title: null,
    platform: null,
    hasWoocommerce: false,
    sitemapUrl: null,
    domainExpiresAt: null,
    sslValidTo: null,
    warnings: [],
  };
  const expiry = findDomainExpiry(registrableDomain, get);

  let home = null;
  for (const url of [`https://${domain}/`, `https://www.${domain}/`, `http://${domain}/`]) {
    try {
      home = await get(url);
      break;
    } catch (err) {
      out.warnings.push(`${url}: ${describeError(err)}`);
    }
  }
  out.domainExpiresAt = await expiry;
  if (!home) return out;

  const final = new URL(home.url);
  out.reachable = true;
  out.httpStatus = home.status;
  out.finalHost = final.hostname;
  out.url = `${final.origin}/`;
  out.title = cleanText(await readOr(readTitle(home.body), ""));
  out.siteName = await findSiteName(home.body);
  if (home.status === 403 || home.headers.get("cf-mitigated") === "challenge") {
    out.warnings.push("The site blocks our requests. Allow our User-Agent in its firewall or Cloudflare.");
  } else if (home.status >= 400) {
    out.warnings.push(`The homepage returned HTTP ${home.status}.`);
  }
  if (parseHost(final.hostname) !== domain) out.warnings.push(`The site redirects to ${final.hostname}.`);

  const [platform, sitemapUrl, ssl] = await Promise.all([
    findPlatform(final.origin, get),
    findSitemap(final.origin, get),
    final.protocol === "https:" ? sslExpiry(final.hostname) : null,
  ]);
  out.platform = platform || /\/wp-(content|includes)\//.test(home.body) ? "wordpress" : "other";
  out.hasWoocommerce = platform?.woo ?? false;
  out.sitemapUrl = sitemapUrl;
  out.sslValidTo = ssl;
  return out;
}

const parseHost = (h: string) => h.replace(/^www\./, "");
