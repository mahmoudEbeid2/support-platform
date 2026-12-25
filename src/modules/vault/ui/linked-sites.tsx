"use client";

import { Check, Ellipsis, Link2, Repeat, Unlink } from "lucide-react";
import Link from "next/link";
import { useState } from "react";
import { FormDialog, useAction } from "@/ui/form";
import { Badge, Button, Card, Field, Select } from "@/ui/kit";
import { DropdownMenu } from "@/ui/menu";
import { confirmLinksAction, linkOneAction, unlinkAction } from "../actions";
import { ROLE_LABELS, SITE_ROLES, type SiteRole } from "../constants";
import type { AccountView } from "../service";
import { ChooseAccount, type Choice } from "./choose-account";
import { RoleBadges } from "./labels";

/** The sites of one account. `manage`: the other accounts and all sites, null for people who only look. */
export function LinkedSites({ account, manage, opensSites }: { account: AccountView; manage: { others: Choice[]; sites: { id: string; name: string }[] } | null; opensSites: boolean }) {
  const [pending, run] = useAction();
  const [changing, setChanging] = useState<{ siteId: string; name: string; role: SiteRole } | null>(null);
  const waiting = account.sites.filter((s) => !s.confirmed);
  const rows = [...new Set(account.sites.map((s) => s.siteId))].map((id) => account.sites.filter((s) => s.siteId === id)).sort((a, b) => Number(a.every((l) => l.confirmed)) - Number(b.every((l) => l.confirmed)));
  const several = new Set(waiting.map((l) => l.siteId)).size > 1;
  return (
    <Card
      title={<>Sites <span className="num text-hint">{rows.length}</span></>}
      actions={manage && (
        <div className="flex flex-wrap gap-2">
          {several && <Button variant="secondary" disabled={pending} onClick={() => run(() => confirmLinksAction(waiting.map((l) => l.id)))}><Check /> Confirm all</Button>}
          <FormDialog label="Link a site" icon={<Link2 />} title="Link a site" description={`What is in ${account.name}?`} action={linkOneAction.bind(null, account.id)} submit="Link">
            <Field label="Site"><Select name="siteId" required defaultValue=""><option value="" disabled>Choose a site</option>{manage.sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
            <Field label="For" hint="If another account was there for this, this one takes its place."><Select name="role">{SITE_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}</Select></Field>
          </FormDialog>
        </div>
      )}
    >
      {rows.length ? (
        <ul className="divide-y divide-line">
          {rows.map((links) => {
            const [site] = links;
            const open = links.filter((l) => !l.confirmed);
            return (
              <li key={site!.siteId} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3 first:pt-0 last:pb-0">
                <div className="min-w-40 flex-1">
                  {opensSites ? <Link href={`/sites/${site!.siteId}`} className="type-label rounded-control wrap-anywhere hover:underline">{site!.name}</Link> : <span className="type-label wrap-anywhere">{site!.name}</span>}
                  <p className="type-hint wrap-anywhere text-muted">{site!.domain}</p>
                </div>
                <div className="flex flex-wrap items-center gap-1">
                  <RoleBadges roles={links.map((l) => l.role)} />
                  {open.length > 0 && <Badge tone="warn" icon={Link2}>Linked automatically</Badge>}
                </div>
                {manage && (
                  <div className="flex items-center gap-1">
                    {open.length > 0 && <Button variant="secondary" disabled={pending} onClick={() => run(() => confirmLinksAction(open.map((l) => l.id)))}>Confirm</Button>}
                    <DropdownMenu
                      trigger={<Button variant="ghost" size="icon" aria-label={`More for ${site!.name}`}><Ellipsis /></Button>}
                      groups={[
                        links.map((l) => ({ label: `Change: ${ROLE_LABELS[l.role]}`, icon: Repeat, onSelect: () => setChanging({ siteId: l.siteId, name: l.name, role: l.role }) })),
                        links.map((l) => ({ label: `Unlink: ${ROLE_LABELS[l.role]}`, icon: Unlink, onSelect: () => run(() => unlinkAction(l.id)) })),
                      ]}
                    />
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : <p className="text-muted">No site is linked yet.</p>}
      {manage && changing && (
        <ChooseAccount
          key={`${changing.siteId}:${changing.role}`} open onOpenChange={(open) => !open && setChanging(null)}
          site={{ id: changing.siteId, name: changing.name }} role={changing.role} current={account.id} likely={[]} others={[account, ...manage.others]}
        />
      )}
    </Card>
  );
}
