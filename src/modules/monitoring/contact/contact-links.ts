import { loadPage } from "@/core/html/load";

export const FILE = /\.(pdf|jpe?g|png|gif|webp|svg|zip|xml|mp4|docx?)$/i;
export const CONTACT = /contact|kontakt|contacto|iletisim|iletişim|bize-ulas|اتصل|تواصل/i;

export const pathOf = (url: string) => {
  const { pathname } = new URL(url);
  try { return decodeURIComponent(pathname); } catch { return pathname; }
};

/** Links to the contact page, by its address or its name. */
export function contactLinks(html: string, home: string): string[] {
  const $ = loadPage(html);
  const here = new URL(home);
  return [...new Set($("a[href]").toArray().flatMap((a) => {
    try {
      const u = new URL($(a).attr("href")!, home);
      u.hash = "";
      return /^https?:$/.test(u.protocol) && u.host === here.host && !FILE.test(u.pathname) && (CONTACT.test(pathOf(u.href)) || (CONTACT.test($(a).text()) && $(a).text().length < 40)) ? [u.href] : [];
    } catch {
      return [];
    }
  }))];
}
