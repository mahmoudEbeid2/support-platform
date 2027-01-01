import { cn } from "@/ui/cn";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { FULL } from "../constants";
import type { MailboxView } from "../mailboxes";

export const size = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toLocaleString("en", { maximumFractionDigits: 1 })} GB` : `${Math.round(mb).toLocaleString("en")} MB`);

/** How full a mailbox is. Null when nobody knows. */
export function Usage({ box: b, tz }: { box: MailboxView; tz: string }) {
  const error = b.quotaError && <p className="type-hint wrap-anywhere text-warn-text">cPanel: {b.quotaError}</p>;
  if (b.quotaUsedMb === null) return error || null;
  const percent = b.quotaLimitMb ? Math.round((b.quotaUsedMb / b.quotaLimitMb) * 100) : null;
  const [text, bar] = percent === null || percent < FULL.warning ? ["text-fg-2", "bg-ok"] : percent < FULL.critical ? ["text-warn-text", "bg-warn"] : ["text-bad-text", "bg-bad"];
  return (
    <div className="max-w-xs space-y-1">
      <p className={text}><span className="num">{size(b.quotaUsedMb)}</span>{b.quotaLimitMb ? <> of <span className="num">{size(b.quotaLimitMb)}</span> · <span className="num">{percent}%</span> full</> : " used, no limit"}</p>
      {percent !== null && <div aria-hidden className="h-1.5 overflow-hidden rounded-full bg-surface-3"><div className={cn("h-full rounded-full", bar)} style={{ width: `${Math.min(100, percent)}%` }} /></div>}
      {b.quotaCheckedAt && <p className="type-hint text-hint">{{ cpanel: "From cPanel", imap: "From the mail server", manual: "Typed by hand" }[b.quotaSource ?? "manual"]}, <RelativeTime date={b.quotaCheckedAt} exact={formatDate(b.quotaCheckedAt, tz)} /></p>}
      {error}
    </div>
  );
}
