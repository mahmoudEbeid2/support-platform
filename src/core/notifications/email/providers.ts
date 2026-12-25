import { Transform } from "node:stream";
import { createTransport } from "nodemailer";
import { Resend } from "resend";
import { type EmailProvider, type MailConfig, securityOf } from "./config";

export interface ReadyEmail {
  from: string;
  replyTo?: string;
  to: string;
  subject: string;
  html: string;
  text: string;
  /** The same key is the same email. */
  key?: string;
}

/**
 * Why it failed decides what happens next:
 * - `provider`: this provider couldn't send it. Another one can.
 * - `message`: the email itself is wrong, such as a bad address. Nobody can send it.
 * - `busy`: the same email is being sent right now. Ask the same provider again later.
 * - `unclear`: the server had the whole email when the connection broke. Sending again could deliver it twice.
 */
export type FailureKind = "provider" | "message" | "busy" | "unclear";
export class EmailError extends Error {
  constructor(readonly kind: FailureKind, message: string) {
    super(message);
  }
}
/** Returns when the provider accepted the email. Throws an `EmailError` otherwise. */
export type Transport = (m: ReadyEmail, config: MailConfig) => Promise<void>;

/* ---------- Resend ---------- */

export function resendFailure(e: { name?: string; statusCode?: number | null; message: string }): FailureKind {
  // The key was used already: either it is on its way now, or it was accepted before.
  if (e.statusCode === 409) return "busy";
  // A wrong sender is our setting, not the message. The other provider may accept it.
  if (e.name === "invalid_from_address" || /\bfrom\b/i.test(e.message)) return "provider";
  return e.statusCode === 400 || e.statusCode === 422 ? "message" : "provider";
}

const resend: Transport = async ({ key, ...m }, config) => {
  const signal = AbortSignal.timeout(20_000);
  const { error } = await new Resend(config.resend.apiKey).emails.send(m, { idempotencyKey: key, signal }).catch((err: Error) => {
    throw new EmailError("provider", signal.aborted ? "No answer in 20 seconds" : err.message);
  });
  if (error) throw new EmailError(resendFailure(error), `${error.message}${error.statusCode ? ` (${error.statusCode})` : ""}`);
};

/* ---------- SMTP ---------- */

interface SmtpFailure {
  code?: string;
  command?: string;
  responseCode?: number;
  message: string;
}

/** `handedOver`: the server has the whole email. */
export function smtpFailure(e: SmtpFailure, handedOver: boolean): FailureKind {
  if (handedOver && !e.responseCode) return "unclear";
  if (e.code !== "EENVELOPE") return "provider";
  if (e.command === "API") return /sender/i.test(e.message) ? "provider" : "message";
  // 5.7.x means "you may not": relaying or signing in, so it's about the server and not about the address.
  const refused = e.command === "RCPT TO" && (e.responseCode ?? 0) >= 500 && ![530, 535].includes(e.responseCode!);
  return refused && !/\b5\.7\.\d|relay|authenticat/i.test(e.message) ? "message" : "provider";
}

const isLocal = (host: string) => ["localhost", "127.0.0.1", "::1"].includes(host);

const smtp: Transport = async ({ key, ...m }, { smtp: s }) => {
  const { host } = s;
  const security = securityOf(s);
  const secure = security === "ssl";
  let handedOver = false;
  const transport = createTransport({
    host, port: Number(s.port), secure,
    // Without TLS from the start, it must be switched on before the password is sent.
    requireTLS: security === "starttls" && !isLocal(host),
    // Only when someone chose it: everything, also the password, is readable on the way.
    ignoreTLS: security === "none",
    auth: { user: s.username, pass: s.password },
    connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000,
    disableFileAccess: true, disableUrlAccess: true,
  });
  // The body is only read after the server said it wants it.
  transport.use("stream", (mail, done) => {
    mail.message.transform(() => new Transform({
      transform: (chunk, _, next) => next(null, chunk),
      flush: (next) => {
        handedOver = true;
        next();
      },
    }));
    done();
  });
  // Stays well under the time after which the worker takes the email again.
  const signal = AbortSignal.timeout(90_000);
  const domain = m.from.match(/@([\w.-]+)/)?.[1] ?? "localhost";
  try {
    // The same id for the same email: many mailboxes then show it once.
    await transport.sendMail({ ...m, messageId: key && `<${key}@${domain}>`, signal } as Parameters<typeof transport.sendMail>[0]);
  } catch (err) {
    const e = err as SmtpFailure;
    const kind = smtpFailure(e, handedOver);
    throw new EmailError(kind, kind === "unclear" ? `The connection broke after the email was handed over, so it may have arrived. It was not sent again. (${e.message})` : e.message);
  } finally {
    transport.close();
  }
};

export const realTransports: Record<EmailProvider, Transport> = { resend, smtp };
