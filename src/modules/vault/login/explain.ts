import { SECURITY_LABELS, type Security } from "../constants";
import type { LoginPart } from "./words";

export interface Tried { protocol: "imap" | "pop3" | "smtp"; host: string; port: number; security: Security; username: string }

const USUAL = { imap: { ssl: 993, starttls: 143 }, pop3: { ssl: 995, starttls: 110 }, smtp: { ssl: 465, starttls: 587 } } as const;
const isUsual = (t: Tried) => t.security !== "none" && USUAL[t.protocol][t.security] === t.port;
const usual = (t: Tried) => `port ${USUAL[t.protocol].ssl} with ${SECURITY_LABELS.ssl}`;

interface Failure { message?: string; code?: string; cause?: unknown; authenticationFailed?: boolean; responseCode?: number; responseText?: string; response?: string; serverResponseCode?: string }

/** Who a certificate is for, from "…altnames: DNS:a.com, DNS:*.a.com". */
const certificateNames = (said: string) => [...(said.split(/cert's altnames:/i)[1] ?? "").matchAll(/DNS:([^\s,]+)/g)].map((m) => m[1]!.toLowerCase());

/** Turns what went wrong into a kind and something to do about it. What the server said stays out of it. */
export function explainLogin(err: unknown, t: Tried): LoginPart {
  const chain: Failure[] = [];
  for (let e = err as Failure | undefined; e && chain.length < 5; e = e.cause as Failure | undefined) chain.push(e);
  const codes = chain.map((e) => e.code ?? "").join(" ");
  const said = chain.map((e) => `${e.message ?? ""} ${e.responseText ?? ""} ${e.response ?? ""} ${e.serverResponseCode ?? ""}`).join(" ");
  const all = `${codes} ${said}`;
  const is = (re: RegExp) => re.test(all);
  const google = /(^|\.)(gmail|google|googlemail)\.com$/.test(t.host);
  const microsoft = /(^|\.)(office365|outlook)\.com$/.test(t.host);

  if (is(/private address/)) return { kind: "private", hint: `${t.host} points to a private address, so we don't connect to it.` };
  if (is(/altnames|ERR_TLS_CERT_ALTNAME_INVALID/)) {
    const names = certificateNames(said);
    const name = names.find((n) => !n.startsWith("*.")) ?? names[0];
    return { kind: "tls", hint: name ? `The certificate is for ${name}. Use that host, or ${t.host} once it has its own certificate.` : `The certificate isn't for ${t.host}. Use the host that the email company gives.` };
  }
  if (is(/CERT_HAS_EXPIRED|certificate has expired/)) return { kind: "tls", hint: "The certificate of the server expired. Renew it there, in cPanel with AutoSSL." };
  if (is(/self.signed|UNABLE_TO_VERIFY|UNABLE_TO_GET_ISSUER|CERT_NOT_YET_VALID|CERT_UNTRUSTED|unable to verify/i)) return { kind: "tls", hint: "Nobody known signed the certificate of the server. Make a real one there, in cPanel with AutoSSL." };
  if (is(/wrong version number|packet length too long|unknown protocol|ERR_SSL|EPROTO|STARTTLS|\bSTLS\b|ETLS|TLS upgrade/i)) return { kind: "tls", hint: isUsual(t) ? "The server doesn't speak this kind of security on this port. Ask the email company which port to use." : `The security doesn't fit port ${t.port}. Try ${usual(t)}.` };

  if (is(/5\.7\.139|SmtpClientAuthentication is disabled|basic authentication is disabled/i)) return { kind: "auth", hint: "Microsoft doesn't allow a password for this mailbox. Turn on “Authenticated SMTP” for it in the Microsoft 365 admin center." };
  if (is(/ETHROTTLE|too many (simultaneous )?(connections|logins)|\b421\b|\b4[25]4 4\.7|try again later|temporar/i)) return { kind: "busy", hint: "Too many logins at once, or it is busy. Try again in some minutes." };
  if (chain.some((e) => e.authenticationFailed) || is(/EAUTH|POP3_AUTH|\b53[45]\b/)) {
    const hint = google ? "Google needs an App Password here, not the normal password of the account."
      : microsoft ? "Microsoft 365 often refuses passwords for mail programs. Check the password in the webmail first."
      : !t.username.includes("@") ? "The username is usually the whole email address."
      : "Type the password again, or set a new one at the email company.";
    return { kind: "auth", hint };
  }

  if (is(/ENOTFOUND|EAI_AGAIN|ENODATA|EDNS/)) return { kind: "connect", hint: `There is no server called ${t.host}. Check the name.` };
  if (is(/ECONNREFUSED/)) return { kind: "connect", hint: isUsual(t) ? `${t.host} doesn't accept connections on port ${t.port}. Check the host, or its firewall.` : `Nothing answers on port ${t.port}. Try ${usual(t)}.` };
  if (is(/ETIMEDOUT|time?d? ?-?out|_TIMEOUT|EHOSTUNREACH|ENETUNREACH|aborted/i)) return { kind: "timeout", hint: isUsual(t) ? "The host is wrong, or its firewall doesn't let our server in." : `Try ${usual(t)}. If that doesn't answer either, a firewall may block our server.` };
  if (is(/ECONNRESET|EPIPE|ECONNECTION|ESOCKET|NoConnection|ClosedAfter|closed|socket/i)) return { kind: "connect", hint: isUsual(t) ? "The server closed the connection. Its firewall may block our server." : `The server closed the connection. Try ${usual(t)}.` };
  return { kind: "other", hint: "It gave a reason we don't know. Try the same login in a mail program." };
}
