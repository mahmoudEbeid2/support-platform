/** The title of a page as it is written there, with its entities. */
export const pageTitle = (html: string) => html.match(/<title[^>]*>([^<]*)/i)?.[1] ?? "";
