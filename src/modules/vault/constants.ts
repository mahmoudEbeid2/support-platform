export const ACCOUNT_KINDS = ["registrar", "hosting", "dns", "design", "email", "other"] as const;
export type AccountKind = (typeof ACCOUNT_KINDS)[number];
export const KIND_LABELS: Record<AccountKind, string> = { registrar: "Domains", hosting: "Hosting", dns: "DNS", design: "Design", email: "Email", other: "Other" };

/** What an account does for a site. A site has at most one account for each. */
export const SITE_ROLES = ["registrar", "hosting", "dns", "email_hosting", "other"] as const;
export type SiteRole = (typeof SITE_ROLES)[number];
export const ROLE_LABELS: Record<SiteRole, string> = { registrar: "Domain", hosting: "Hosting", dns: "DNS", email_hosting: "Email hosting", other: "Other" };
/** The ones we find out by looking at a site. */
export const FOUND_ROLES = ["registrar", "hosting", "dns", "email_hosting"] as const satisfies SiteRole[];
export type FoundRole = (typeof FOUND_ROLES)[number];

export const ACCESS_STATUSES = ["have_access", "no_access", "unknown"] as const;
export type AccessStatus = (typeof ACCESS_STATUSES)[number];
export const ACCESS_LABELS: Record<AccessStatus, string> = { have_access: "We have access", no_access: "No access", unknown: "Not known" };

export const VAULT_ACTIONS = ["reveal", "copy", "totp", "backup_codes", "totp_edit", "share_create", "share_open", "share_revoke", "create", "edit", "access", "archive", "restore", "cleanup", "export"] as const;
export type VaultAction = (typeof VAULT_ACTIONS)[number];

/** Of passwords and codes together, for one person. */
export const REVEALS_PER_HOUR = 30;
/** How long a revealed password stays on the screen. */
export const SHOWN_SECONDS = 30;

export const TOTP_ALGORITHMS = ["sha1", "sha256", "sha512"] as const;
export type TotpAlgorithm = (typeof TOTP_ALGORITHMS)[number];
/** How long the 2FA codes keep changing on the screen after one look. */
export const CODES_SECONDS = 120;

export const SECURITIES = ["ssl", "starttls", "none"] as const;
export type Security = (typeof SECURITIES)[number];
export const SECURITY_LABELS: Record<Security, string> = { ssl: "SSL/TLS", starttls: "STARTTLS", none: "None" };
export const INCOMING_TYPES = ["imap", "pop3"] as const;
export type IncomingType = (typeof INCOMING_TYPES)[number];

export const SHARE_HOURS = [1, 24, 72, 168] as const;
/** After this many wrong PINs the link is dead. */
export const PIN_TRIES = 5;

/** When a mailbox is almost full, and when it is urgent. In percent. */
export const FULL = { warning: 85, critical: 95 } as const;
