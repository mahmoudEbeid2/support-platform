export const EMAIL_PROVIDERS = ["resend", "smtp"] as const;
export type EmailProvider = (typeof EMAIL_PROVIDERS)[number];
export const providerName: Record<EmailProvider, string> = { resend: "Resend", smtp: "SMTP" };

type Env = Record<string, string | undefined>;

/** The sender. SMTP can have its own, because Resend only sends from a domain it verified. */
export const senderOf = (p: EmailProvider, env: Env = process.env) => (p === "smtp" && env.SMTP_FROM) || env.EMAIL_FROM || "";

/** The settings each provider needs, besides the sender. SMTP_SECURE is optional. */
const NEEDS: Record<EmailProvider, string[]> = {
  resend: ["RESEND_API_KEY"],
  smtp: ["SMTP_HOST", "SMTP_PORT", "SMTP_USER", "SMTP_PASSWORD"],
};

export interface EmailSetup {
  primary: EmailProvider | null;
  fallback: EmailProvider | null;
  /** What the settings or EMAIL_PROVIDER ask for, when that provider isn't fully set or doesn't exist. */
  ignored: string | null;
}

/** `chosen` comes from the settings of the workspace, and wins over EMAIL_PROVIDER. */
export function emailSetup(env: Env = process.env, chosen?: EmailProvider | ""): EmailSetup {
  const ready = EMAIL_PROVIDERS.filter((p) => senderOf(p, env) && NEEDS[p].every((name) => env[name]));
  const wanted = chosen || env.EMAIL_PROVIDER?.trim().toLowerCase();
  // Resend comes first in the list, so it wins when nothing is chosen.
  const primary = ready.find((p) => p === wanted) ?? ready[0] ?? null;
  return { primary, fallback: ready.find((p) => p !== primary) ?? null, ignored: wanted && wanted !== primary ? wanted : null };
}

/** Without a provider the app runs, but offers nothing that needs an email. */
/** The names that are still empty, for each provider. Never the values. */
export const missingSettings = (env: Env = process.env): Record<EmailProvider, string[]> => ({
  resend: [...(senderOf("resend", env) ? [] : ["EMAIL_FROM"]), ...NEEDS.resend.filter((n) => !env[n])],
  smtp: [...(senderOf("smtp", env) ? [] : ["SMTP_FROM"]), ...NEEDS.smtp.filter((n) => !env[n])],
});

export const emailConfigured = () => emailSetup().primary !== null;

/** Mail servers sometimes repeat what they were sent. */
export function hideSecrets(text: string, env: Env = process.env) {
  const { RESEND_API_KEY, SMTP_USER = "", SMTP_PASSWORD } = env;
  const base64 = (s: string) => Buffer.from(s).toString("base64");
  const secrets = [RESEND_API_KEY, ...(SMTP_PASSWORD ? [SMTP_PASSWORD, encodeURIComponent(SMTP_PASSWORD), base64(SMTP_PASSWORD), base64(`\0${SMTP_USER}\0${SMTP_PASSWORD}`)] : [])];
  return secrets.reduce<string>((t, secret) => (secret ? t.replaceAll(secret, "[hidden]") : t), text);
}
