import { findPhoneNumbersInText, isSupportedCountry, parsePhoneNumberFromString, type CountryCode, type PhoneNumber } from "libphonenumber-js/max";
import { loadPage } from "@/core/html/load";
import type { ContactKind } from "./kinds";

export interface Found {
  kind: ContactKind;
  key: string;
  /** For people. */
  value: string;
  /** As it is written on the page, when it can be seen there. */
  text?: string;
}

/** The country a site is for, from the end of its address. Numbers without a country code are read with it. */
export function countryOf(host: string): CountryCode | undefined {
  const end = host.toLowerCase().split(".").at(-1)!.toUpperCase();
  const code = end === "UK" ? "GB" : end;
  // Used for anything but the country they belong to.
  return !["CO", "IO", "ME", "TV", "AI", "CC", "WS", "FM", "AG", "LY"].includes(code) && isSupportedCountry(code) ? code : undefined;
}

/** "٠١٢" and "۰۱۲" are digits too. */
const latin = (s: string) => s.replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x660)).replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x6f0));

const phoneValue = (n: PhoneNumber) => ({ key: n.number + (n.ext ? `x${n.ext}` : ""), value: n.formatInternational() });
/** "0212 555 01 02" and "+90 (212) 555-0102" are one number. Null when it isn't one. */
export function readPhone(raw: string, country?: CountryCode) {
  const text = latin(raw).trim();
  const n = parsePhoneNumberFromString(text, country) ?? parsePhoneNumberFromString(text.replace(/^00/, "+"));
  return n?.isValid() ? phoneValue(n) : null;
}

const EMAIL = /[a-z0-9](?:[a-z0-9._%+-]{0,62}[a-z0-9_])?@(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}/gi;
const FILE = /\.(png|jpe?g|gif|svg|webp|avif|css|js|ico)$/i;
export function readEmail(raw: string) {
  const value = raw.trim().toLowerCase();
  return value.match(EMAIL)?.[0] === value && !FILE.test(value) ? { key: value, value } : null;
}

/** Cloudflare hides addresses from robots like us: the first byte is the key of the others. */
export function decodeCfEmail(hex: string) {
  const bytes = hex.match(/^(?:[0-9a-f]{2})+$/i) ? [...hex.matchAll(/../g)].map((m) => parseInt(m[0], 16)) : [];
  return String.fromCharCode(...bytes.slice(1).map((b) => b ^ bytes[0]!));
}

const urlOf = (href: string) => {
  try {
    return new URL(href.trim());
  } catch {
    return null;
  }
};

/** wa.me/90532…, api.whatsapp.com/send?phone=…, whatsapp://send?phone=… A link that only shares a page has no number. */
export function readWhatsapp(href: string) {
  const u = urlOf(href);
  if (!u) return null;
  const host = u.hostname.replace(/^www\./, "");
  const number = host === "wa.me" ? u.pathname.slice(1) : u.protocol === "whatsapp:" || /(^|\.)whatsapp\.com$/.test(host) ? u.searchParams.get("phone") : null;
  const digits = latin(number ?? "").replace(/\D/g, "").replace(/^00/, "");
  return digits ? readPhone(`+${digits}`) : null;
}

const NETWORKS: [name: string, host: RegExp][] = [
  ["Facebook", /^(facebook\.com|fb\.com)$/], ["Instagram", /^instagram\.com$/], ["X", /^(x\.com|twitter\.com)$/], ["LinkedIn", /^([a-z]{2}\.)?linkedin\.com$/],
  ["YouTube", /^youtube\.com$/], ["TikTok", /^tiktok\.com$/], ["Pinterest", /^([a-z]{2}\.)?pinterest\.[a-z.]+$/], ["Snapchat", /^snapchat\.com$/], ["Telegram", /^(t\.me|telegram\.me)$/],
];
/** A post, a video or a "share this" button is not an account. */
const NOT_ACCOUNT = /^\/?$|^\/(share|sharer|sharearticle|intent|dialog|plugins|tr|p|reel|reels|stories|explore|watch|embed|shorts|playlist|results|search|hashtag|i|home|pin|photo|events|groups|feed|posts|login|policies|privacy|help|legal)(\/|\.php|$)|\/(status|posts|videos|video|photos|reel)\//i;
export function readSocial(href: string) {
  const u = urlOf(/^https?:/i.test(href.trim()) ? href : `https://${href.trim()}`);
  if (!u) return null;
  const host = u.hostname.replace(/^(www|m|mobile|web)\./, "");
  const network = NETWORKS.find(([, h]) => h.test(host))?.[0];
  if (!network || NOT_ACCOUNT.test(u.pathname)) return null;
  const id = /^\/profile\.php$/i.test(u.pathname) ? u.searchParams.get("id") : null;
  let path = u.pathname.replace(/\/+$/, "");
  try { path = decodeURI(path); } catch { /* As it is. */ }
  return { key: `${network}:${(id ?? path.replace(/^\/@?/, "")).toLowerCase()}`, value: `https://${host}${path}${id ? `?id=${id}` : ""}`, network };
}
export const networkOf = (key: string) => key.split(":")[0]!;

const words = (s: string) => latin(s).toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/ı/g, "i").match(/[\p{L}\p{N}]+/gu) ?? [];
export function readAddress(raw: string) {
  const value = raw.replace(/\s+/g, " ").replace(/\s+([,.])/g, "$1").trim();
  const all = words(value);
  return value.length <= 250 && all.length >= 3 ? { key: all.join(" "), value } : null;
}
/** One is often shorter: without the floor, or without the country. */
export function sameAddress(a: string, b: string) {
  const [short, long] = [new Set(a.split(" ")), new Set(b.split(" "))].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  // Two branches in one city differ in the numbers.
  const numbers = (s: Set<string>) => [...s].filter((w) => /^\d+$/.test(w));
  if (numbers(short).some((n) => !long.has(n))) return false;
  return [...short].filter((w) => long.has(w)).length >= short.size * 0.7;
}

/** One value of any kind, as someone typed it. */
export function readValue(kind: ContactKind, raw: string, country?: CountryCode): { key: string; value: string } | null {
  switch (kind) {
    case "email": return readEmail(raw);
    case "phone": return readPhone(raw, country);
    case "whatsapp": return readWhatsapp(raw) ?? readPhone(raw, country);
    case "address": return readAddress(raw);
    case "social": return readSocial(raw);
  }
}

const BLOCKS = "address,article,aside,blockquote,br,button,dd,div,dl,dt,fieldset,figcaption,figure,footer,form,h1,h2,h3,h4,h5,h6,header,hr,li,main,nav,ol,option,p,section,table,td,th,tr,ul";
const MAX_TEXT = 200_000;

/** Every address in JSON-LD, at any depth. */
function ldAddresses(node: unknown, depth = 0): string[] {
  if (!node || typeof node !== "object" || depth > 8) return [];
  const n = node as Record<string, unknown>;
  if (n["@type"] === "PostalAddress") {
    const part = (k: string) => (typeof n[k] === "string" ? (n[k] as string).trim() : "");
    return part("streetAddress") ? [["streetAddress", "postalCode", "addressLocality", "addressRegion"].map(part).filter(Boolean).join(", ")] : [];
  }
  return Object.values(n).flatMap((v) => ldAddresses(v, depth + 1));
}

/** All the contact info on a page, each value once. */
export function extractContacts(html: string, country?: CountryCode): Found[] {
  const $ = loadPage(html);
  const out = new Map<string, Found>();
  const add = (kind: ContactKind, v: { key: string; value: string } | null, text?: string) => {
    if (!v) return;
    const id = `${kind}:${v.key}`;
    const old = out.get(id);
    if (!old) out.set(id, { kind, key: v.key, value: v.value, ...(text && { text }) });
    else if (text && !old.text) old.text = text;
  };
  $("script[type='application/ld+json']").each((_, el) => {
    try {
      for (const a of ldAddresses(JSON.parse($(el).text()))) add("address", readAddress(a));
    } catch { /* Broken data of a plugin. */ }
  });
  $("[data-cfemail]").each((_, el) => void $(el).text(decodeCfEmail($(el).attr("data-cfemail")!)));
  $("script,style,noscript,template,svg,iframe,textarea,select").remove();
  $(BLOCKS).each((_, el) => void $(el).before("\n").append("\n"));

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href")!.trim();
    const seen = $(el).text().replace(/\s+/g, " ").trim();
    if (/^mailto:/i.test(href)) {
      let to = href.slice(7).split("?")[0]!;
      try { to = decodeURIComponent(to); } catch { /* As it is. */ }
      for (const one of to.split(",")) add("email", readEmail(one));
    } else if (/^tel:/i.test(href)) {
      let number = href.slice(4);
      try { number = decodeURIComponent(number); } catch { /* As it is. */ }
      const v = readPhone(number, country);
      add("phone", v, v && readPhone(seen, country)?.key === v.key ? seen : undefined);
    } else {
      add("whatsapp", readWhatsapp(href));
      if (/^https?:/i.test(href)) add("social", readSocial(href));
    }
  });
  $("address").each((_, el) => {
    const copy = $(el).clone();
    copy.find("a[href^='tel:'],a[href^='mailto:']").remove();
    const text = copy.text().replace(EMAIL, " ").replace(/\s+/g, " ").trim();
    if (/\d/.test(text)) add("address", readAddress(text), text);
  });

  const text = $("body").text().slice(0, MAX_TEXT);
  for (const [m] of text.matchAll(EMAIL)) add("email", readEmail(m), m);
  // Arabic digits have the same length, so the places stay right.
  for (const p of findPhoneNumbersInText(latin(text), country ? { defaultCountry: country } : undefined)) {
    const raw = text.slice(p.startsAt, p.endsAt);
    // "20261225" can be a valid number somewhere. People write a phone with a plus, a zero in front, or spaces.
    if (!/^\s*[(+0٠۰]/.test(raw) || !p.number.isValid()) continue;
    add("phone", phoneValue(p.number), raw.replace(/\s+/g, " ").trim());
  }
  return [...out.values()];
}
