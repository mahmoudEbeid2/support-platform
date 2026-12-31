import type { IncomingType, Security } from "../constants";

/** `private`: the name points into our own network, so we don't connect. `off`: no server is set. */
export const LOGIN_KINDS = ["works", "auth", "connect", "tls", "timeout", "private", "busy", "other", "off"] as const;
export type LoginKind = (typeof LOGIN_KINDS)[number];
export const LOGIN_WORDS: Record<LoginKind, string> = {
  works: "Works",
  auth: "Wrong username or password",
  connect: "Can't connect",
  tls: "Problem with the secure connection",
  timeout: "No answer in time",
  private: "Not a public server",
  busy: "The server is busy",
  other: "The server refused",
  off: "No server is set",
};

/** Never what the server said: some repeat what they were sent. */
export interface LoginPart { kind: LoginKind; hint?: string }
export interface LoginResult { incoming: LoginPart; outgoing: LoginPart }
/** What is needed to log in, except the password. */
export interface MailSettings {
  address: string;
  username: string;
  incomingType: IncomingType;
  incomingHost: string;
  incomingPort: number;
  incomingSecurity: Security;
  outgoingHost: string;
  outgoingPort: number;
  outgoingSecurity: Security;
}
export const SETTING_KEYS = ["username", "incomingType", "incomingHost", "incomingPort", "incomingSecurity", "outgoingHost", "outgoingPort", "outgoingSecurity"] as const satisfies (keyof MailSettings)[];

const parts = (r: LoginResult) => [r.incoming, r.outgoing];
/** Everything that is set works, and something is set. */
export const loginWorks = (r: LoginResult) => parts(r).some((p) => p.kind === "works") && parts(r).every((p) => p.kind === "works" || p.kind === "off");
/** What the test says about the password itself. Null: nothing, because no server got as far as that. One server that takes it is enough. */
export const passwordVerdict = (r: LoginResult): "works" | "wrong" | null => (parts(r).some((p) => p.kind === "works") ? "works" : parts(r).some((p) => p.kind === "auth") ? "wrong" : null);
/** The first thing that is wrong. */
export const loginError = (r: LoginResult): LoginKind | null => (loginWorks(r) ? null : (parts(r).find((p) => p.kind !== "works" && p.kind !== "off")?.kind ?? "off"));

/** "Incoming: works. Outgoing: wrong username or password." */
export const loginText = (r: LoginResult) => ([["Incoming", r.incoming], ["Outgoing", r.outgoing]] as const).filter(([, p]) => p.kind !== "off").map(([name, p]) => `${name}: ${LOGIN_WORDS[p.kind].replace(/^./, (c) => c.toLowerCase())}.`).join(" ");
