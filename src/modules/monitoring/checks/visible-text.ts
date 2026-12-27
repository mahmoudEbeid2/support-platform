import { loadPage } from "@/core/html/load";

/** The text as a visitor reads it: entities, and tags inside a sentence. */
export const visibleText = (html: string) => loadPage(html)("body").text().replace(/\s+/g, " ").trim();
