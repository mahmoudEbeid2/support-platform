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

/** A ticket as its card in the chat shows it. */
export interface TicketCard {
  type: "ticket";
  id: string;
  number: number;
  title: string;
  status: "new" | "in_progress" | "waiting" | "done";
  priority: "normal" | "high" | "urgent";
  ticketType: "design" | "technical" | "content" | "domain" | "other";
  assignee: string | null;
  /** Who opened it. Null: the monitor. */
  by: string | null;
}
export type NoteData = TicketCard | { type: "ticket_done"; id: string; number: number; by: string | null };

export { looksSecret } from "@/core/text/looks-secret";
