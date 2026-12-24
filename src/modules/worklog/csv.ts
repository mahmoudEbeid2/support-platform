import { WORK_LABELS } from "./constants";
import type { WorkEntry } from "./service";

/** A cell that starts like a formula would run in Excel. */
const cell = (v: string | number | null) => {
  const text = typeof v === "string" && /^[=+\-@\t\r]/.test(v) ? `'${v}` : String(v ?? "");
  return /[",\n\r]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
};

/** For client reports, the oldest first. */
export function workCsv(entries: WorkEntry[]) {
  const rows = [...entries].reverse().map((e) => [e.doneAt, WORK_LABELS[e.type], e.title, e.description, e.author ?? "Seen on the site", e.durationMinutes, e.ticketNumber && `#${e.ticketNumber}`, e.links.map((l) => (l.label ? `${l.label}: ${l.url}` : l.url)).join("\n")]);
  // The mark at the start tells Excel that it is UTF-8.
  return `\uFEFF${[["Date", "Type", "Title", "Details", "Done by", "Minutes", "Ticket", "Links"], ...rows].map((r) => r.map(cell).join(",")).join("\r\n")}\r\n`;
}
