import { getDomainWithoutSuffix } from "tldts";

/** What pages call themselves when nobody gave them a title. */
const NO_NAME = new Set(["home", "homepage", "home page", "main page", "index", "welcome", "start", "ana sayfa", "anasayfa", "hoş geldiniz", "الرئيسية", "الصفحة الرئيسية", "page d'accueil", "accueil", "inicio", "startseite", "just a moment...", "403 forbidden", "404 not found", "access denied", "coming soon", "under construction"]);
/** Between a name and what comes after it. A hyphen and a colon only with a space: "Coca-Cola", "24:7". */
const BETWEEN = /\s*[–—|·•»]\s*|\s+[-~]\s+|:\s+/;
const MAX = 60;
const plain = (s: string) => s.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** "addvet.com" → "Addvet", when the site says nothing better. */
export function nameOfDomain(domain: string) {
  const label = (getDomainWithoutSuffix(domain) ?? domain).split("-").filter(Boolean).map((w) => w[0]!.toUpperCase() + w.slice(1)).join(" ");
  return label || domain;
}

/**
 * A name that fits in a list: what the site calls itself, otherwise the part of the title
 * that is a name ("Addvet – Veterinary Pharmaceuticals Manufacturer in Jordan" → "Addvet").
 */
export function shortName({ siteName, title, domain }: { siteName?: string | null; title?: string | null; domain: string }): string {
  const label = plain(getDomainWithoutSuffix(domain) ?? "");
  const parts = (text: string | null | undefined) => (text ?? "").replace(/\s+/g, " ").trim().split(BETWEEN).map((p) => p.trim()).filter((p) => p && plain(p) && !NO_NAME.has(p.toLowerCase()));
  const like = (p: string) => label.length > 2 && plain(p).length > 2 && (plain(p).includes(label) || label.includes(plain(p)));
  const pick = (all: string[]) => {
    const fits = all.filter((p) => p.length <= MAX);
    // "Buy pills online | Eurovet": the name can also come last.
    return fits.find(like) ?? fits[0];
  };
  const own = pick(parts(siteName));
  if (own) return own;
  const found = parts(title);
  // One long sentence without a separator is a slogan, not a name.
  return (found.length > 1 || (found[0]?.length ?? 0) <= 30 ? pick(found) : undefined) ?? nameOfDomain(domain);
}
