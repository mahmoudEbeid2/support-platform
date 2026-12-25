"use client";

import { Link2 } from "lucide-react";
import Link from "next/link";
import { useAction } from "@/ui/form";
import { Badge, textLink } from "@/ui/kit";
import { confirmLinksAction } from "../actions";
import type { AccessStatus, SiteRole } from "../constants";
import { ChooseAccount, type Choice } from "./choose-account";
import { AccessBadge } from "./labels";

export interface SiteAccount {
  role: SiteRole;
  linkId: string;
  accountId: string;
  name: string;
  status: AccessStatus;
  note: string;
  confirmed: boolean;
}

const small = "type-hint rounded-control text-brand hover:underline disabled:opacity-50";

/** The account behind one thing of a site. `manage`: the accounts to choose from, null for people who only look. */
export function SiteAccountLine({ site, role, account: a, manage, change }: {
  site: { id: string; name: string };
  role: SiteRole;
  account: SiteAccount | null;
  /** Offers another account also for one that is confirmed. */
  change?: boolean;
  manage: { likely: Choice[]; others: Choice[]; /** The form for a new one, filled in. */ add: string } | null;
}) {
  const [pending, run] = useAction();
  const choose = (word: string) => manage && <ChooseAccount trigger={<button type="button" className={small}>{word}</button>} site={site} role={role} current={a?.accountId ?? null} likely={manage.likely} others={manage.others} />;
  if (a) {
    return (
      <div className="mt-1 space-y-1">
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1"><Link href={`/accounts/${a.accountId}`} className={`${textLink} type-hint wrap-anywhere`}>{a.name}</Link><AccessBadge status={a.status} note={a.note} /></p>
        {!a.confirmed && (
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <Badge tone="warn" icon={Link2}>Linked automatically</Badge>
            {manage && <><button type="button" disabled={pending} className={small} onClick={() => run(() => confirmLinksAction([a.linkId]))}>Confirm</button>{choose("Change")}</>}
          </p>
        )}
        {a.confirmed && change && manage && <p>{choose("Change")}</p>}
      </div>
    );
  }
  if (!manage) return null;
  return (
    <p className="mt-1 flex flex-wrap items-center gap-x-3">
      {manage.likely.length > 0 && choose("Choose the account")}
      {!manage.likely.length && <Link href={manage.add} className={small}>Add account</Link>}
    </p>
  );
}
