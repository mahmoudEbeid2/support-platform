import type { EmailProvider } from "./config";

/** Where it was sent through, for the sentence. */
export interface Tried { host?: string; port?: string; from?: string }

const SMTP: [RegExp, (t: Tried) => string][] = [
  [/5\.7\.139|SmtpClientAuthentication is disabled|basic authentication is disabled/i, () => "Microsoft doesn't allow a password for this mailbox. Turn on “Authenticated SMTP” for it in the Microsoft 365 admin center."],
  [/application-specific password|5\.7\.9\b/i, () => "Google wants an App Password here, not the normal password of the account."],
  [/invalid login|\b535\b|\b534\b|EAUTH|authentication (failed|unsuccessful)|missing credentials/i, ({ host }) => `The username or password is wrong.${/gmail|google/i.test(host ?? "") ? " Google needs an App Password." : ""}`],
  [/ENOTFOUND|EAI_AGAIN|EDNS/i, ({ host }) => `There is no server called ${host || "that"}. Check the host.`],
  [/ECONNREFUSED/i, ({ host, port }) => `${host} doesn't accept connections on port ${port}. Check the port.`],
  [/wrong version number|packet length too long|unknown protocol|greeting never received/i, ({ port }) => `The security doesn't fit port ${port}. Port 465 needs SSL/TLS, port 587 needs STARTTLS.`],
  [/ETIMEDOUT|connection timeout|EHOSTUNREACH|ENETUNREACH|timed? ?out|aborted/i, ({ host, port }) => `No answer from ${host} on port ${port}. The port is probably blocked, by a firewall or by the company that hosts this server.`],
  [/altnames|does not match certificate/i, ({ host }) => `The certificate of the server isn't for ${host}. Use the host name that your email company gives.`],
  [/certificate|self.signed/i, () => "The certificate of the server can't be trusted: it expired, or nobody known signed it."],
  [/STARTTLS|ETLS|upgrade.*TLS/i, ({ port }) => `The server doesn't offer STARTTLS on port ${port}. Try SSL/TLS on port 465.`],
  [/relay/i, () => "The server refuses to send for this account to other domains. Sign in with a mailbox of that server."],
  [/sender|mail from|from address|not owned|send as/i, ({ from }) => `The server doesn't let this account send as ${from || "this address"}. Use the address of the mailbox, or allow the other one there.`],
  [/recipient|user unknown|mailbox (unavailable|not found)|no such user|5\.1\.1/i, () => "The server refused the address it was sent to. Check that address."],
  [/\b(421|450|451|452|454)\b|too many|rate|limit/i, () => "The server is busy, or too many emails were sent. Try again later."],
  [/ECONNRESET|socket|closed/i, ({ port }) => `The server closed the connection. Check that the security fits port ${port}.`],
];

const RESEND: [RegExp, (t: Tried) => string][] = [
  [/only send testing emails|verify a domain/i, () => "Without a verified domain, Resend only sends to the address of your own Resend account. Verify your domain there."],
  [/not verified|domain.*verif/i, ({ from }) => `The domain of ${from || "the sender"} isn't verified in Resend.`],
  [/api key|\(401\)|unauthori[sz]ed/i, () => "The API key is wrong, or it was deleted in Resend."],
  [/restricted|\(403\)/i, () => "This API key may not send from this address. Check its permissions in Resend."],
  [/\bfrom\b/i, ({ from }) => `Resend doesn't accept ${from || "this address"} as the sender.`],
  [/\bto\b.*(field|address)|recipient/i, () => "Resend refused the address it was sent to. Check that address."],
  [/\(429\)|rate|quota|limit/i, () => "Too many emails were sent with this Resend account. Try again later."],
  [/no answer|fetch|network|resolve/i, () => "Resend couldn't be reached from this server. Try again in a minute."],
];

const TELEGRAM: [RegExp, () => string][] = [
  [/unauthorized|not found$|HTTP 40[14]/i, () => "The bot token is wrong. Copy it again from @BotFather."],
  [/chat not found/i, () => "The bot can't find that chat. Add the bot to the group first, then check the ID."],
  [/kicked|not a member/i, () => "The bot isn't in that group any more. Add it again."],
  [/not enough rights|have no rights|need administrator/i, () => "The bot may not write in that chat. Allow it to send messages."],
  [/upgraded to a supergroup/i, () => "The group got a new ID. Use the new one, it starts with -100."],
  [/blocked by the user|can't initiate/i, () => "This person has to open the bot and press Start first."],
  [/TimeoutError|TypeError|HTTP 5/i, () => "Telegram couldn't be reached from this server. Try again in a minute."],
];

/** What went wrong, for someone who doesn't read mail server codes. Null: we don't know it. */
export function explain(channel: EmailProvider | "telegram", error: string, tried: Tried = {}): string | null {
  const known = channel === "telegram" ? TELEGRAM : channel === "smtp" ? SMTP : RESEND;
  // "Chat not found" also ends like a wrong token, so the exact ones win.
  const order = channel === "telegram" && /chat not found/i.test(error) ? TELEGRAM.slice(1) : known;
  return order.find(([pattern]) => pattern.test(error))?.[1](tried) ?? null;
}
