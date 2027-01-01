import { bytesFreed, hasFilter, isForGood, messagesText, sizeText, type CleanupMode, type CleanupRules, type CleanupState, type FolderRole } from "./words";

/** Many mailboxes at once: shared by the server and the browser. */

export type Scope = { kind: "all" } | { kind: "sites"; ids: string[] } | { kind: "mailboxes"; ids: string[] };
export const RUN_STATES = ["preview", "ready", "running", "done", "cancelled", "failed", "expired"] as const satisfies CleanupState[];
export type RunState = (typeof RUN_STATES)[number];

export const EVERY = ["daily", "weekly", "monthly"] as const;
export type Every = (typeof EVERY)[number];
export const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"] as const;
export interface Schedule { every: Every; weekday: number; monthday: number; at: string }
export const scheduleText = (s: Schedule) => `${s.every === "daily" ? "Every day" : s.every === "weekly" ? `Every ${WEEKDAYS[s.weekday]}` : `On day ${s.monthday} of every month`} at ${s.at}`;
const EVERY_WORDS: Record<Every, string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly" };
export const everyText = (e: Every) => EVERY_WORDS[e];

/** What has to be typed to delete for good. */
export const DELETE_ALL = "DELETE ALL";
export const MAX_MAILBOXES = 500;
/** For each mailbox, when nobody watches. */
export const POLICY_MAX = 20_000;
/** What a cleanup moved to the trash stays there at least this long, whatever a policy says about the trash. */
export const KEEP_DAYS = 30;

/** It reaches emails that aren't in the spam or the trash. */
export const beyondTrash = (r: CleanupRules) => hasFilter(r) && !!r.roles?.some((x) => x !== "junk" && x !== "trash");

export interface PolicyInput extends Schedule { name: string; enabled: boolean; dryRun: boolean; scope: Scope; rules: CleanupRules }
const SUGGESTED_RULES: CleanupRules = { emptySpam: false, emptyTrash: false, olderMonths: null, olderDays: 30, before: null, largerMb: null, attachments: false, from: "", subject: "", folders: [], skipFlagged: true };
const suggested = (name: string, role: FolderRole, at: string): PolicyInput => ({ name, enabled: true, dryRun: false, scope: { kind: "all" }, rules: { ...SUGGESTED_RULES, roles: [role] }, every: "weekly", weekday: 0, monthday: 1, at });
export const SUGGESTED: PolicyInput[] = [suggested("Empty Spam older than 30 days", "junk", "03:30"), suggested("Empty Trash older than 30 days", "trash", "04:30")];

export interface Skipped { mailboxId: string; address: string; siteId: string; site: string; why: string }
export interface RunSummary {
  /** Where something was found or done. */
  mailboxes: number;
  sites: number;
  messages: number;
  bytes: number;
  /** In bytes. What was only moved still takes its space. */
  freed: number;
  failed: number;
  skipped: number;
  /** Mailboxes that had more than one run may take. */
  more: number;
}

export interface RunFolder { name: string; role: FolderRole; messages: number; bytes: number; oldest: string | null }
/** One mailbox of a run. */
export interface RunRow {
  id: string;
  mailboxId: string;
  address: string;
  siteId: string;
  site: string;
  state: CleanupState;
  /** More than a look was started. */
  begun: boolean;
  /** What the preview counted. */
  folders: RunFolder[];
  messages: number;
  bytes: number;
  oldest: string | null;
  done: { next: number; messages: number; bytes: number; freed: number };
  usedMb: number | null;
  limitMb: number | null;
  usedAfterMb: number | null;
  hasTrash: boolean;
  more: boolean;
  /** Folders that didn't work, and what wasn't found. */
  notes: string[];
  waiting: boolean;
  error: string | null;
}
export interface RunView {
  id: string;
  state: RunState;
  mode: CleanupMode | null;
  dry: boolean;
  what: string;
  /** The policy, or the person. */
  who: string;
  mine: boolean;
  rows: RunRow[];
  skipped: Skipped[];
  summary: RunSummary | null;
  copy: "running" | "done" | "failed" | null;
  stopping: boolean;
  error: string | null;
  at: string;
  finishedAt: string | null;
}

/** What didn't work. That a mailbox has no spam folder is fine. */
export const problemOf = (x: Pick<RunRow, "error" | "notes">) => x.error ?? x.notes.find((n) => !n.startsWith("There is no ")) ?? null;

export const mailboxesText = (n: number) => `${n.toLocaleString("en")} mailbox${n === 1 ? "" : "es"}`;
export const sitesText = (n: number) => `${n.toLocaleString("en")} site${n === 1 ? "" : "s"}`;
/** "14 mailboxes on 6 sites · 18,430 messages · 11.2 GB" */
export const totalsText = (t: Pick<RunSummary, "mailboxes" | "sites" | "messages" | "bytes">) => `${mailboxesText(t.mailboxes)} on ${sitesText(t.sites)} · ${messagesText(t.messages)} · ${sizeText(t.bytes)}`;
/** Of a preview. Mailboxes without a match don't count. */
export function totals(rows: RunRow[], mode: CleanupMode) {
  const some = rows.filter((r) => r.messages);
  return { mailboxes: some.length, sites: new Set(some.map((r) => r.siteId)).size, messages: some.reduce((n, r) => n + r.messages, 0), bytes: some.reduce((n, r) => n + r.bytes, 0), freed: some.reduce((n, r) => n + bytesFreed(r.folders, mode), 0) };
}
/** It can't be moved anywhere, because this mailbox has no trash. */
export const noTrash = (r: Pick<RunRow, "hasTrash" | "folders">, mode: CleanupMode) => !r.hasTrash && r.folders.some((f) => !isForGood(f.role, mode));

/** "9,210 messages, 4.1 GB freed on 18 mailboxes" */
export const summaryText = (s: RunSummary, dry: boolean) =>
  !s.messages ? "nothing to clean up" : dry ? `${messagesText(s.messages)}, ${sizeText(s.bytes)} would go on ${mailboxesText(s.mailboxes)}` : `${messagesText(s.messages)}, ${sizeText(s.freed)} freed on ${mailboxesText(s.mailboxes)}`;
