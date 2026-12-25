/** Safe for the browser: names and rules, no settings. */
export const EMAIL_PROVIDERS = ["resend", "smtp"] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];
export const providerName: Record<EmailProvider, string> = { resend: "Resend", smtp: "SMTP" };

export const SECURITY = ["ssl", "starttls", "none"] as const;
export type Security = (typeof SECURITY)[number];

type Env = Record<string, string | undefined>;

/** Every value is a text, and empty means that it isn't set. */
export interface Sender { fromName: string; fromAddress: string; replyTo: string }
export interface SmtpConfig extends Sender { host: string; port: string; security: Security | ""; username: string; password: string }
export interface ResendConfig extends Sender { apiKey: string }
export interface MailConfig {
  smtp: SmtpConfig;
  resend: ResendConfig;
  /** Which one should go first. Empty: Resend if it is ready, otherwise SMTP. */
  preferred: string;
}

/** `Support <support@example.com>` or only the address. */
function splitSender(from = ""): Pick<Sender, "fromName" | "fromAddress"> {
  const parts = from.trim().match(/^(.*?)\s*<([^<>]+)>$/);
  return parts ? { fromName: parts[1]!.replace(/^"|"$/g, ""), fromAddress: parts[2]!.trim() } : { fromName: "", fromAddress: from.trim() };
}

/** What the server env says. */
export function fromEnv(env: Env = process.env): MailConfig {
  const secure = env.SMTP_SECURE?.trim();
  return {
    // SMTP can have its own sender, because Resend only sends from a domain it verified.
    smtp: {
      host: env.SMTP_HOST?.trim() ?? "", port: env.SMTP_PORT?.trim() ?? "", security: secure ? (/^(true|1|yes)$/i.test(secure) ? "ssl" : "starttls") : "",
      username: env.SMTP_USER ?? "", password: env.SMTP_PASSWORD ?? "", ...splitSender(env.SMTP_FROM || env.EMAIL_FROM), replyTo: "",
    },
    resend: { apiKey: env.RESEND_API_KEY ?? "", ...splitSender(env.EMAIL_FROM), replyTo: "" },
    preferred: env.EMAIL_PROVIDER?.trim().toLowerCase() ?? "",
  };
}

/** The sender as mail servers want it. */
export function senderOf(p: EmailProvider, config: MailConfig) {
  const { fromName, fromAddress } = config[p];
  if (!fromAddress || !fromName) return fromAddress;
  return `${/[,;:@()."\\]/.test(fromName) ? `"${fromName.replace(/["\\]/g, "")}"` : fromName} <${fromAddress}>`;
}

/** SSL from the start on port 465, otherwise STARTTLS. */
export const securityOf = ({ security, port }: Pick<SmtpConfig, "security" | "port">): Security => security || (port === "465" ? "ssl" : "starttls");

/** What each provider can't work without, in the words of the page. */
const NEEDS = {
  smtp: { host: "Host", port: "Port", username: "Username", password: "Password", fromAddress: "From address" },
  resend: { apiKey: "API key", fromAddress: "From address" },
} as const;

/** What is still empty, for each provider. Never the values. */
export function missingSettings(config: MailConfig): Record<EmailProvider, string[]> {
  const empty = <T extends object>(values: T, needs: Partial<Record<keyof T, string>>) => (Object.keys(needs) as (keyof T)[]).filter((k) => !values[k]).map((k) => needs[k]!);
  return { smtp: empty(config.smtp, NEEDS.smtp), resend: empty(config.resend, NEEDS.resend) };
}

export interface EmailSetup {
  primary: EmailProvider | null;
  fallback: EmailProvider | null;
  /** Who should go first, when that provider isn't fully set or doesn't exist. */
  ignored: string | null;
}

export function emailSetup(config: MailConfig): EmailSetup {
  const missing = missingSettings(config);
  const ready = EMAIL_PROVIDERS.filter((p) => !missing[p].length);
  // Resend comes first in the list, so it wins when nothing is chosen.
  const primary = ready.find((p) => p === config.preferred) ?? ready[0] ?? null;
  return { primary, fallback: ready.find((p) => p !== primary) ?? null, ignored: config.preferred && config.preferred !== primary ? config.preferred : null };
}

/** Mail servers sometimes repeat what they were sent. */
export function hideSecrets(text: string, { smtp: { username, password }, resend: { apiKey } }: MailConfig) {
  const base64 = (s: string) => Buffer.from(s).toString("base64");
  const secrets = [apiKey, ...(password ? [password, encodeURIComponent(password), base64(password), base64(`\0${username}\0${password}`)] : [])];
  return secrets.reduce<string>((t, secret) => (secret ? t.replaceAll(secret, "[hidden]") : t), text);
}
