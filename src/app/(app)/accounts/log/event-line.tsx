import type { listVaultEvents } from "@/modules/vault/audit";
import type { VaultAction } from "@/modules/vault/constants";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";

export type VaultEvent = Awaited<ReturnType<typeof listVaultEvents>>[number];

export const VAULT_WORDS: Record<VaultAction, string> = {
  reveal: "opened the password or notes of", copy: "copied from", totp: "saw 2FA codes of", backup_codes: "opened the 2FA backup codes of", totp_edit: "changed the 2FA of", share_create: "made a share link for", share_open: "opened a share link of", share_revoke: "took back a share link of",
  create: "added", edit: "changed", access: "changed who can see", archive: "archived", restore: "restored", cleanup: "cleaned up", export: "downloaded a copy of emails from",
};

/** `short`: on the page of the account itself. */
export const EventLine = ({ event: e, tz, short }: { event: VaultEvent; tz: string; short?: boolean }) => (
  <li>
    <p className="break-words text-fg-2"><span className="font-medium text-fg">{e.actor}</span> {VAULT_WORDS[e.action]} {short ? "it" : e.itemName}{e.detail && `: ${e.detail}`}</p>
    <p className="type-hint text-hint"><RelativeTime date={e.at} exact={formatDate(e.at, tz)} />{e.ip && <> · <span className="num">{e.ip}</span></>}</p>
  </li>
);
