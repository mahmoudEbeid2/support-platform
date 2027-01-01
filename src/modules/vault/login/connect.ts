import type { LookupAddress } from "node:dns";
import { isIP } from "node:net";
import { ImapFlow } from "imapflow";
import { createTransport } from "nodemailer";
import { safeLookup } from "@/core/http/safe-fetch";
import type { Security } from "../constants";
import { explainLogin, type Tried } from "./explain";
import { pop3Login } from "./pop3";
import type { LoginPart, LoginResult, MailSettings } from "./words";

/** For each step, and a little more for the whole of one server. */
export const WAIT_MS = 10_000;
const WHOLE_MS = 20_000;

/** The address to connect to. Looked up once, so DNS can't change between the check and the connection. */
export type Resolve = (host: string) => Promise<string>;
export const publicAddress: Resolve = (host) =>
  new Promise((resolve, reject) => {
    safeLookup(host, { all: true }, (err, found) => {
      if (err) return reject(err);
      const list = found as unknown as LookupAddress[];
      // Many servers have no IPv6.
      resolve((list.find((a) => a.family === 4) ?? list[0]!).address);
    });
  });

export interface Server { host: string; port: number; security: Security }
const named = (host: string) => (isIP(host) ? undefined : host);

/** The caller closes it. Nothing of what is sent is ever logged. `idleMs`: how long it may say nothing once we are in. */
export function imapClient(s: Server, ip: string, auth: { user: string; pass: string }, waitMs = WAIT_MS, idleMs = waitMs) {
  const client = new ImapFlow({
    host: ip, port: s.port, secure: s.security === "ssl", ...(named(s.host) && { servername: s.host }),
    // Without TLS from the start, it must be switched on before the password is sent. "None": only when someone chose it.
    ...(s.security !== "ssl" && { doSTARTTLS: s.security === "starttls" }),
    auth, logger: false, disableAutoIdle: true, connectionTimeout: waitMs, greetingTimeout: waitMs, socketTimeout: idleMs, maxLiteralSize: 2 * 1024 * 1024,
  });
  // It also comes as a rejection. Without a listener it would stop the process.
  client.on("error", () => undefined);
  return client;
}

export function smtpTransport(s: Server, ip: string, auth: { user: string; pass: string }, waitMs = WAIT_MS) {
  return createTransport({
    host: ip, port: s.port, secure: s.security === "ssl", requireTLS: s.security === "starttls", ignoreTLS: s.security === "none",
    ...(named(s.host) && { tls: { servername: s.host } }),
    auth, logger: false, connectionTimeout: waitMs, greetingTimeout: waitMs, socketTimeout: waitMs, disableFileAccess: true, disableUrlAccess: true,
  });
}

/** Rejects when it takes too long, and always tidies up. */
export async function within<T>(ms: number, work: Promise<T>, close: () => void): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, no) => (timer = setTimeout(() => no(Object.assign(new Error("Timeout"), { code: "ETIMEDOUT" })), ms)));
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer!);
    work.catch(() => undefined);
    close();
  }
}

/** Megabytes. Null: no limit. */
export interface Quota { used: number; limit: number | null }
export interface LoginDeps { resolve?: Resolve; waitMs?: number }
const MB = 1024 * 1024;

/** Logs in to both servers with these settings, and nothing else: no email is read or sent. */
export async function tryLogin(m: MailSettings, password: string, { resolve = publicAddress, waitMs = WAIT_MS }: LoginDeps = {}): Promise<{ result: LoginResult; quota: Quota | null }> {
  const auth = { user: m.username || m.address, pass: password };
  let quota: Quota | null = null;
  const part = async (t: Omit<Tried, "username">, run: (ip: string) => Promise<unknown>): Promise<LoginPart> => {
    if (!t.host) return { kind: "off" };
    try {
      await run(await within(waitMs, resolve(t.host), () => undefined));
      return { kind: "works", ...(t.security === "none" && { hint: "Without security, the password can be read on the way." }) };
    } catch (err) {
      return explainLogin(err, { ...t, username: auth.user });
    }
  };
  const incoming = { host: m.incomingHost, port: m.incomingPort, security: m.incomingSecurity };
  const outgoing = { host: m.outgoingHost, port: m.outgoingPort, security: m.outgoingSecurity };
  const whole = Math.min(WHOLE_MS, waitMs * 2);

  const readQuota = async (client: ImapFlow) => {
    const found = await client.getQuota("INBOX").catch(() => false as const);
    const storage = found ? found.storage : undefined;
    if (storage?.usage !== undefined) quota = { used: Math.round((storage.usage / MB) * 10) / 10, limit: storage.limit ? Math.round((storage.limit / MB) * 10) / 10 : null };
  };
  const [first, second] = await Promise.all([
    part({ protocol: m.incomingType, ...incoming }, async (ip) => {
      if (m.incomingType === "pop3") {
        const stop = new AbortController();
        return within(whole, pop3Login({ ip, servername: named(m.incomingHost), port: incoming.port, security: incoming.security, ...auth, timeoutMs: waitMs, signal: stop.signal }), () => stop.abort());
      }
      const client = imapClient(incoming, ip, auth, waitMs);
      await within(whole, client.connect(), () => client.authenticated || client.close());
      // It is only extra: the login worked.
      await within(waitMs, readQuota(client), () => client.close()).catch(() => undefined);
    }),
    part({ protocol: "smtp", ...outgoing }, async (ip) => {
      const transport = smtpTransport(outgoing, ip, auth, waitMs);
      await within(whole, transport.verify(), () => transport.close());
    }),
  ]);
  return { result: { incoming: first, outgoing: second }, quota };
}
