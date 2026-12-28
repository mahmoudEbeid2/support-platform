import type { NoteData } from "./constants";

/** One line of a message for the list of channels. Shared with the browser. */
export function previewOf(m: { kind: "message" | "note"; body: string; data: NoteData | null; deleted: boolean; mine: boolean; author: { name: string }; files: unknown[] }) {
  if (m.data?.type === "ticket") return `Ticket #${m.data.number}${m.data.title && ` · ${m.data.title}`}`;
  if (m.data?.type === "ticket_done") return `#${m.data.number} marked done by ${m.data.by ?? "the monitor"}`;
  const text = m.deleted ? "Message deleted" : m.body.replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/[*_`~>#]+/g, "").replace(/\s+/g, " ").trim().slice(0, 120) || "A file";
  return `${m.mine ? "You" : m.author.name.split(/[\s@]/)[0]}: ${text}`;
}
