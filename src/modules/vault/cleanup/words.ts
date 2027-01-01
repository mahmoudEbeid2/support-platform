/** Shared by the server and the browser. */

export const FOLDER_ROLES = ["inbox", "junk", "trash", "sent", "drafts", "archive", "other"] as const;
export type FolderRole = (typeof FOLDER_ROLES)[number];
export interface CleanFolder { path: string; name: string; role: FolderRole }
/** Ticked from the start. Drafts can't be ticked at all. */
export const startsTicked = (f: Pick<CleanFolder, "role">) => !["sent", "drafts", "archive"].includes(f.role);

export const CLEANUP_STATES = ["preview", "ready", "running", "done", "cancelled", "failed", "expired"] as const;
export type CleanupState = (typeof CLEANUP_STATES)[number];
/** Only one of these for each mailbox. */
export const OPEN_STATES = ["preview", "ready", "running"] as const satisfies CleanupState[];
export const isOpen = (s: CleanupState) => (OPEN_STATES as readonly CleanupState[]).includes(s);

/** `trash`: moved there. What is in the trash or the spam folder is always deleted for good. */
export const CLEANUP_MODES = ["trash", "delete"] as const;
export type CleanupMode = (typeof CLEANUP_MODES)[number];
export const isForGood = (role: FolderRole, mode: CleanupMode) => mode === "delete" || role === "trash" || role === "junk";

/** In one run. */
export const MAX_MESSAGES = 50_000;
export const SAMPLES = 20;
/** How long a preview can be used. */
export const READY_MINUTES = 60;

export const AGES = [{ months: 6, label: "6 months" }, { months: 12, label: "1 year" }, { months: 24, label: "2 years" }, { months: 36, label: "3 years" }, { months: 60, label: "5 years" }] as const;
/** Of many mailboxes at once, where the spam and the trash matter most. */
export const DAY_AGES = [30, 90] as const;
export const SIZES_MB = [5, 10, 25] as const;

export interface CleanupRules {
  emptySpam: boolean;
  emptyTrash: boolean;
  olderMonths: number | null;
  /** Instead of months. */
  olderDays?: number | null;
  /** "2024-01-31": older than this day. */
  before: string | null;
  largerMb: number | null;
  attachments: boolean;
  from: string;
  subject: string;
  /** Where the filters look. */
  folders: string[];
  /** The same, for many mailboxes: each one names its folders its own way. */
  roles?: FolderRole[];
  skipFlagged: boolean;
}
export const hasFilter = (r: CleanupRules) => !!(r.olderMonths || r.olderDays || r.before || r.largerMb || r.attachments || r.from || r.subject);

const ROLE_NAMES: Record<FolderRole, string> = { inbox: "Inbox", other: "other folders", junk: "Spam", trash: "Trash", sent: "Sent", archive: "Archive", drafts: "Drafts" };
/** "Spam + older than 2 years". What was typed to search for stays out of it, because this goes into logs. */
export function rulesText(r: CleanupRules): string {
  const filters = [
    r.olderMonths && `older than ${AGES.find((a) => a.months === r.olderMonths)?.label ?? `${r.olderMonths} months`}`,
    r.olderDays && `older than ${r.olderDays} days`,
    r.before && `older than ${r.before}`,
    r.largerMb && `larger than ${r.largerMb} MB`,
    r.attachments && "with attachments",
    r.from && "from a sender",
    r.subject && "with a word in the subject",
  ].filter(Boolean).join(", ");
  return [r.emptySpam && "Spam", r.emptyTrash && "Trash", filters && r.roles ? `${FOLDER_ROLES.filter((x) => r.roles!.includes(x)).map((x) => ROLE_NAMES[x]).join(", ")} ${filters}` : filters].filter(Boolean).join(" + ").replace(/^./, (c) => c.toUpperCase());
}

export interface SampleMessage { date: string | null; from: string; subject: string; bytes: number }
export interface FoundFolder {
  path: string;
  name: string;
  role: FolderRole;
  /** When the server changes it, the numbers of the messages mean something else. */
  uidValidity: string;
  messages: number;
  bytes: number;
  oldest: string | null;
  newest: string | null;
  sample: SampleMessage[];
}
export interface Found {
  folders: FoundFolder[];
  /** What couldn't be looked at, and why. */
  notes: string[];
  /** There is more than one run may take. */
  more: boolean;
  /** Where things are moved to. Null: there is no trash. */
  trash: string | null;
}
export interface FolderProgress {
  path: string;
  /** How many of its messages were looked at. */
  next: number;
  messages: number;
  bytes: number;
  error?: string;
  /** Started, and not known yet if it worked. */
  doing?: { messages: number; bytes: number };
}

export const MB = 1024 * 1024;
export const sizeText = (bytes: number) => {
  const mb = bytes / MB;
  if (mb >= 1024) return `${(mb / 1024).toLocaleString("en", { maximumFractionDigits: 1 })} GB`;
  if (mb >= 1) return `${Math.round(mb).toLocaleString("en")} MB`;
  return bytes ? `${Math.max(1, Math.round(bytes / 1024))} KB` : "0 MB";
};
export const messagesText = (n: number) => `${n.toLocaleString("en")} message${n === 1 ? "" : "s"}`;

/** What is deleted for good, and so gives space back at once. */
export const bytesFreed = (folders: { role: FolderRole; bytes: number }[], mode: CleanupMode) => folders.filter((f) => isForGood(f.role, mode)).reduce((n, f) => n + f.bytes, 0);

/** "moved to Trash", "deleted for good", or both. */
export function howText(folders: { role: FolderRole; messages: number }[], mode: CleanupMode): string {
  const done = folders.filter((f) => f.messages);
  const gone = done.some((f) => isForGood(f.role, mode));
  const moved = done.some((f) => !isForGood(f.role, mode));
  return gone && moved ? "moved to Trash, Spam and Trash deleted for good" : gone ? "deleted for good" : "moved to Trash";
}

/** What the browser gets. */
export interface CleanupView {
  id: string;
  mailboxId: string;
  address: string;
  state: CleanupState;
  mode: CleanupMode | null;
  what: string;
  /** They started it, so they can go on with it. */
  mine: boolean;
  who: string;
  /** The samples only for who made it. */
  found: Found | null;
  progress: FolderProgress[];
  total: number;
  /** Megabytes. */
  usedMb: number | null;
  limitMb: number | null;
  usedAfterMb: number | null;
  copy: "running" | "done" | "failed" | null;
  stopping: boolean;
  /** It waits before it tries again. */
  waiting: boolean;
  error: string | null;
  finishedAt: string | null;
}
