import type { LoginPart } from "../login/words";

/** `off`: nobody could tell. */
export type SpamTone = "ok" | "warn" | "bad" | "off";
export const AUTH_KEYS = ["spf", "dkim", "dmarc", "ptr", "mx"] as const;
export type AuthKey = (typeof AUTH_KEYS)[number];
export const AUTH_LABELS: Record<AuthKey, string> = { spf: "SPF", dkim: "DKIM", dmarc: "DMARC", ptr: "Reverse DNS", mx: "MX" };

export interface DnsRecord { type: "TXT" | "MX" | "PTR"; name: string; value: string }
export interface AuthItem {
  key: AuthKey;
  tone: SpamTone;
  text: string;
  /** What to add or change, ready to copy. */
  record?: DnsRecord;
}
export interface ListState {
  list: string;
  target: string;
  /** `unknown`: the list doesn't answer us, which is never the same as clean. */
  state: "clean" | "listed" | "unknown";
  meaning?: string;
  /** Where to ask for the removal. */
  link?: string;
}
export interface SpamCheck {
  domain: string;
  /** The address the emails leave from. Null: a big company with many of them, or not known. */
  ip: string | null;
  /** That company: "Google". */
  sender: string | null;
  items: AuthItem[];
  lists: ListState[];
}

export type Verdict = "pass" | "fail" | "none";
/** What happened to one real email. */
export interface SpamTest {
  folder: "inbox" | "spam" | "missing" | null;
  spf?: Verdict;
  dkim?: Verdict;
  dmarc?: Verdict;
  selector?: string;
  dkimDomain?: string;
  ip?: string;
  /** What a filter wrote on it: "2.1". */
  score?: string;
  /** Why there is no answer: the mailbox couldn't send, or our own inbox couldn't be read. */
  error?: { where: "mailbox" | "seed"; part: LoginPart };
}
export const TEST_STATES = ["queued", "running", "done", "failed"] as const;
export type TestState = (typeof TEST_STATES)[number];

const NAMES = { spf: "SPF", dkim: "DKIM", dmarc: "DMARC" } as const;
/** "Inbox · SPF/DKIM/DMARC pass", "Spam · DKIM fail". */
export function testLabel(t: SpamTest): { tone: SpamTone; text: string } {
  if (t.error) return { tone: "off", text: t.error.where === "seed" ? "Our test inbox didn't answer" : "The mailbox couldn't send" };
  if (t.folder === "missing" || !t.folder) return { tone: "warn", text: "Not arrived in 2 minutes" };
  const keys = Object.keys(NAMES) as (keyof typeof NAMES)[];
  const wrong = keys.filter((k) => t[k] && t[k] !== "pass");
  const right = keys.filter((k) => t[k] === "pass");
  const how = wrong.length ? `${wrong.map((k) => NAMES[k]).join("/")} ${wrong.every((k) => t[k] === "none") ? "missing" : "fail"}` : right.length ? `${right.map((k) => NAMES[k]).join("/")} pass` : "";
  return { tone: t.folder === "spam" ? "bad" : wrong.length ? "warn" : "ok", text: [t.folder === "spam" ? "Spam" : "Inbox", how].filter(Boolean).join(" · ") };
}

const WORST: SpamTone[] = ["bad", "warn", "ok", "off"];
/** What a check says in one line. Null: never checked. */
export function checkLabel(checks: (SpamCheck | null)[]): { tone: SpamTone; text: string; wrong: string[] } | null {
  const done = checks.filter((c) => c !== null);
  if (!done.length) return null;
  const listed = [...new Set(done.flatMap((c) => c.lists.filter((l) => l.state === "listed").map((l) => l.list)))];
  const wrong = [...new Set(done.flatMap((c) => c.items.filter((i) => i.tone === "bad" || i.tone === "warn").map((i) => AUTH_LABELS[i.key])))];
  const tones = [...done.flatMap((c) => c.items.map((i) => i.tone)), ...(listed.length ? ["bad" as const] : [])];
  const tone = WORST.find((t) => tones.includes(t)) ?? "off";
  const text = listed.length ? `On a blocklist: ${listed.join(", ")}` : wrong.length ? `To fix: ${wrong.join(", ")}` : tone === "off" ? "Couldn't be checked" : "Set up well, and on no blocklist";
  return { tone, text, wrong: [...listed, ...wrong] };
}
