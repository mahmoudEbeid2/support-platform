// Pure data: the browser uses it too.

/** A channel is a site, or null for General. This is how it is written in an address. */
export const GENERAL = "general";
export const channelKey = (siteId: string | null) => siteId ?? GENERAL;

export const REACTIONS = ["👍", "❤️", "😂", "🎉", "👀", "✅", "🙏", "🔥"] as const;
export type Reaction = (typeof REACTIONS)[number];

export const MAX_MESSAGE = 8000;
/** Messages that are loaded at once. */
export const PAGE = 50;
/** Someone who is mentioned gets an email when they didn't read it by then. */
export const EMAIL_AFTER_MINUTES = 15;
export const PUSH_AFTER_SECONDS = 10;

export const messagePath = (siteId: string | null, seq?: number) =>
  `/chat/${channelKey(siteId)}${seq === undefined ? "" : `?m=${seq}`}`;

export { looksSecret } from "@/core/text/looks-secret";
