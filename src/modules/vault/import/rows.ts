import { mailHosts } from "@/core/providers/mail-hosts";
import type { LoginResult } from "../login/words";
import { loginWorks } from "../login/words";
import type { MailboxInput } from "../mailboxes";
import type { FoundMailbox } from "./read";
import type { Plan, Target } from "./service";

/** A line of the review. Passwords are only here, in the memory of the page, until the dialog closes. */
export interface Row extends FoundMailbox {
  key: number;
  /** Goes along. */
  on: boolean;
  target: Target | null;
  login?: LoginResult;
  /** From the server: that it really tested it. */
  proof?: string;
}
export type RowState = "new" | "exists" | "site" | "invalid";

const ADDRESS = /^[^\s@<>"',;:()|]+@(?:[a-z0-9-]+\.)+[a-z]{2,}$/i;
const HOST = /^([a-z0-9-]+(\.[a-z0-9-]+)*)?$/;
export const domainOf = (address: string) => address.split("@")[1]?.toLowerCase() ?? "";

/** Why it can't be imported. */
export function rowProblem(r: Row, all: Row[] = []): string | null {
  if (!ADDRESS.test(r.address)) return "Not an email address";
  if (!r.password) return "No password";
  if (![r.incomingHost, r.outgoingHost].every((h) => HOST.test(h))) return "The name of a server isn't right";
  if (all.some((x) => x.key < r.key && x.on && x.address === r.address)) return "Twice in the list, with another password";
  return null;
}
export const rowState = (r: Row, plan: Plan, all: Row[] = []): RowState => (rowProblem(r, all) ? "invalid" : plan.existing[r.address] ? "exists" : r.target ? "new" : "site");
/** Ready to be saved. */
export const isGoing = (r: Row, plan: Plan, all: Row[] = []) => r.on && ["new", "exists"].includes(rowState(r, plan, all));

/** The same mailbox twice, as in a text that repeats itself, is one. */
export function merge(found: FoundMailbox[]): FoundMailbox[] {
  const out: FoundMailbox[] = [];
  for (const f of found) {
    const same = out.find((o) => o.address === f.address && (o.password === f.password || !o.password || !f.password));
    if (!same) out.push({ ...f });
    else for (const [k, v] of Object.entries(f)) if (!same[k as keyof FoundMailbox] && v) Object.assign(same, { [k]: v });
  }
  return out;
}

/** `siteId`: opened from the page of a site, so all of them start there. */
export const toRows = (found: FoundMailbox[], plan: Plan, siteId?: string): Row[] =>
  found.map((f, key) => {
    const match = plan.sites.find((s) => f.site && s.domain === f.site.toLowerCase().replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, ""))?.id ?? plan.domains[domainOf(f.address)]?.siteId;
    const id = siteId ?? match;
    // One that is saved already is only changed when someone says so.
    return { ...f, key, on: !plan.existing[f.address], target: id ? { siteId: id } : null };
  });

const secure = (port: number, plainPorts: number[]) => (plainPorts.includes(port) ? ("starttls" as const) : ("ssl" as const));

/** All that is saved, and which servers were only guessed from the domain. `company`: who runs the email of the site, as far as we know. */
export function settings(r: Row, plan: Plan, company = ""): { box: MailboxInput; guessed: { incoming: boolean; outgoing: boolean } } {
  const saved = plan.existing[r.address];
  const { webmail, notes, username, password } = r;
  if (saved) return { box: { ...saved.settings, address: r.address, password, webmailUrl: null }, guessed: { incoming: false, outgoing: false } };
  const start = mailHosts(company, domainOf(r.address));
  const incomingPort = r.incomingPort ?? (r.incomingType === "pop3" ? 995 : 993);
  const outgoingPort = r.outgoingPort ?? (r.outgoingHost ? 465 : start.outgoingPort);
  const page = /^https?:\/\//i.test(webmail) ? webmail : /^[a-z0-9.-]+\.[a-z]{2,}(?:[:/]\S*)?$/i.test(webmail) ? `https://${webmail}` : "";
  return {
    box: {
      address: r.address, username: username || r.address, password, ...(notes && { notes }), webmailUrl: URL.canParse(page) ? page : null,
      provider: r.incomingHost && r.incomingHost !== start.incomingHost ? "" : company,
      incomingType: r.incomingType, incomingHost: r.incomingHost || start.incomingHost, incomingPort, incomingSecurity: secure(incomingPort, [143, 110]),
      outgoingHost: r.outgoingHost || start.outgoingHost, outgoingPort, outgoingSecurity: secure(outgoingPort, [587, 25]),
    },
    guessed: { incoming: !r.incomingHost, outgoing: !r.outgoingHost },
  };
}
export const failed = (r: Row) => !!r.login && !loginWorks(r.login);
