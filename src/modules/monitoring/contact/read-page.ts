import type { CountryCode } from "libphonenumber-js/max";
import { wpObject } from "@/core/pages/findings";
import { extractContacts } from "./extract";

/** Everything the crawl wants to know about one page. */
export const readContactPage = (html: string, url: string, country?: CountryCode) => ({ object: wpObject(html, url) ?? undefined, found: extractContacts(html, country) });
