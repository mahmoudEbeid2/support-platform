import { daysLeft } from "./duration";
import type { RowKind } from "./renewals";
import { RENEWAL_LABELS } from "./ui/labels";

export interface ExpiryDate {
  kind: RowKind;
  /** "Domain", "SSL", or the name of a renewal that has no better word. */
  label: string;
  expiresAt: Date;
  days: number;
}

/** The dates of one site, the nearest first. What has no date yet is left out. */
export function expiryDates(items: { kind: RowKind; name?: string; expiresAt: Date | null | undefined }[], now: Date): ExpiryDate[] {
  return items
    .flatMap(({ kind, name, expiresAt }) => (expiresAt ? [{ kind, label: kind === "other" && name ? name : RENEWAL_LABELS[kind], expiresAt, days: daysLeft(expiresAt, now) }] : []))
    .sort((a, b) => a.expiresAt.getTime() - b.expiresAt.getTime());
}

/** Issuers whose certificates a program renews on the server. Nobody has to pay or to click. */
const AUTOMATIC = /let'?s encrypt|google trust services|zerossl|cpanel|cloudflare/i;
export const renewsItself = (issuer: string | null | undefined) => (issuer ? (issuer.match(AUTOMATIC)?.[0] ?? null) : null);
