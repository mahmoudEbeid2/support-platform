import type { Security } from "@/core/notifications/email/config";

/** `<domain>` becomes the domain of the address it sends from. */
export const PRESETS: { key: string; label: string; host: string; port: string; security: Security | ""; note: string }[] = [
  { key: "own", label: "cPanel / mail of your own domain", host: "mail.<domain>", port: "465", security: "ssl", note: "The username is the whole email address, and the password is the one of that mailbox. The host follows the from address." },
  { key: "google", label: "Google Workspace / Gmail", host: "smtp.gmail.com", port: "587", security: "starttls", note: "Needs an App Password, not your normal one: Google Account › Security › 2-Step Verification › App passwords." },
  { key: "microsoft", label: "Microsoft 365", host: "smtp.office365.com", port: "587", security: "starttls", note: "“Authenticated SMTP” must be on for this mailbox in the admin center. Microsoft is phasing out passwords for this, so it can be refused." },
  { key: "zoho", label: "Zoho", host: "smtp.zoho.com", port: "465", security: "ssl", note: "Accounts of another region use its ending, such as smtp.zoho.eu. With an own domain it can be smtppro.zoho.com." },
  { key: "brevo", label: "Brevo", host: "smtp-relay.brevo.com", port: "587", security: "starttls", note: "The password is the SMTP key from SMTP & API, not the one you sign in with." },
  { key: "mailgun", label: "Mailgun", host: "smtp.mailgun.org", port: "587", security: "starttls", note: "Domains in the EU use smtp.eu.mailgun.org. The login is under the SMTP credentials of the domain." },
  { key: "ses", label: "Amazon SES", host: "email-smtp.us-east-1.amazonaws.com", port: "587", security: "starttls", note: "Change us-east-1 to your region. Use SMTP credentials made in SES, not your AWS keys." },
  { key: "custom", label: "Custom", host: "", port: "", security: "", note: "Copy the values that your email company gives." },
];
