import { ExternalLink, Pencil, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache, type ReactNode } from "react";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { can } from "@/core/permissions/can";
import { listSites } from "@/core/sites/service";
import { isUuid } from "@/core/validation";
import { removeTotpAction, setAccountArchivedAction } from "@/modules/vault/actions";
import { listVaultEvents } from "@/modules/vault/audit";
import { KIND_LABELS } from "@/modules/vault/constants";
import { accessOf } from "@/modules/vault/items";
import { suggest } from "@/modules/vault/match";
import { accessOptions, getAccount, listAccounts } from "@/modules/vault/service";
import { getTotp } from "@/modules/vault/totp";
import { AccountDialog } from "@/modules/vault/ui/account-dialog";
import { GiveAccess, whoSees } from "@/modules/vault/ui/give-access";
import { AccessBadge } from "@/modules/vault/ui/labels";
import { LinkedSites } from "@/modules/vault/ui/linked-sites";
import { LiveCode } from "@/modules/vault/ui/live-code";
import { Secret } from "@/modules/vault/ui/secret";
import { ShareDialog } from "@/modules/vault/ui/share-dialog";
import { SuggestedSites } from "@/modules/vault/ui/suggested-sites";
import { AddTotp, TotpSettings } from "@/modules/vault/ui/totp-dialogs";
import { CopyButton } from "@/ui/copy-button";
import { Crumb } from "@/ui/crumbs";
import { ActionButton } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Button, Card, Details, Notice, PageHeader, textLink } from "@/ui/kit";
import { formContext } from "../context";
import { canShare, shareList } from "../share-list";
import { EventLine } from "../log/event-line";

const load = cache(async (id: string) => {
  const user = await requirePage("vault.read");
  if (!isUuid(id)) notFound();
  const account = await getAccount(user, id).catch((err) => {
    if (err instanceof UserError) notFound();
    throw err;
  });
  return { user, account };
});

export async function generateMetadata({ params }: PageProps<"/accounts/[id]">): Promise<Metadata> {
  return { title: (await load((await params).id)).account.name };
}

export default async function AccountPage({ params }: PageProps<"/accounts/[id]">) {
  const { id } = await params;
  const { user, account: a } = await load(id);
  const context = await formContext(user, id);
  const opensSites = can(user, "core.sites.read");
  const [manage, accounts, sites] = await Promise.all([
    context && Promise.all([accessOf(user, "account", [id]), accessOptions(user), listVaultEvents(user, { itemId: id, limit: 8 })]),
    context ? listAccounts(user) : [],
    context && opensSites ? listSites(user) : [],
  ]);
  const share = a.hasPassword && !a.archivedAt && canShare(user, a.canReveal) ? await shareList(user, { type: "account", id }) : null;
  const totp = a.hasTotp ? await getTotp(user, id) : null;
  const tz = user.workspace.timezone;
  const suggested = context && !a.archivedAt ? suggest(a, context.others, context.sites) : [];
  const responsible = context?.people.find((p) => p.id === a.ownerId)?.name;
  return (
    <>
      <Crumb href={`/accounts/${id}`} name={a.name} />
      <PageHeader
        title={a.name}
        sub={<div className="flex flex-wrap items-center gap-2">{a.provider && <span>{a.provider}</span>}<Badge>{KIND_LABELS[a.kind]}</Badge>{a.isCritical && <Badge tone="warn" icon={TriangleAlert}>Critical</Badge>}{a.archivedAt && <Badge tone="off">Archived</Badge>}</div>}
      >
        {context && (a.archivedAt ? <ActionButton action={setAccountArchivedAction.bind(null, id, false)}>Restore</ActionButton> : (
          <>
            <ActionButton variant="danger" title={`Archive ${a.name}?`} action={setAccountArchivedAction.bind(null, id, true)} confirm="It leaves the lists, and its sites count as not linked. You can restore it.">Archive</ActionButton>
            <AccountDialog account={a} context={context} trigger={<Button variant="secondary"><Pencil /> Edit</Button>} />
          </>
        ))}
      </PageHeader>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="grid min-w-0 gap-4">
          <Card title="Signing in" actions={share && <ShareDialog item={{ type: "account", id }} name={a.name} open={share} />}>
            {a.canReveal && !user.twoFactor.on && <div className="mb-4"><Notice tone="warn">Set up 2FA for your own account to open passwords. <Link href="/account#2fa" className={textLink}>Set up 2FA</Link></Notice></div>}
            <Details
              items={[
                ["Login page", a.loginUrl && <a href={a.loginUrl} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1 wrap-anywhere`}>{new URL(a.loginUrl).host} <ExternalLink size={14} aria-hidden className="shrink-0" /></a>],
                ["Username", a.username && <span className="inline-flex items-center gap-1 wrap-anywhere">{a.username} <CopyButton text={a.username} what="Username" /></span>],
                ["Password", a.hasPassword ? (
                  <div className="space-y-1">
                    <Secret item={{ type: "account", id }} field="secret" canOpen={a.canReveal} />
                    {a.passwordChangedAt && <p className="type-hint text-hint">Saved <RelativeTime date={a.passwordChangedAt} exact={formatDate(a.passwordChangedAt, tz)} /></p>}
                  </div>
                ) : <span className="text-hint">None saved</span>],
                ["Private notes", a.hasNotes ? <Secret item={{ type: "account", id }} field="notes" canOpen={a.canReveal} /> : <span className="text-hint">None</span>],
              ]}
            />
          </Card>
          {(totp || (context && !a.archivedAt)) && (
            <Card title="2FA code" hint={totp ? [totp.issuer, totp.label].filter(Boolean).join(" · ") : "The code that changes every 30 seconds, for whoever may see it"} actions={totp && context && !a.archivedAt && <TotpSettings accountId={id} totp={totp} />}>
              {a.isCritical && <div className="mb-4"><Notice tone="warn">Keep this 2FA on a phone too – if this system is down you&apos;ll need it.</Notice></div>}
              {totp ? (
                <div className="space-y-4">
                  {a.canSeeCodes && !user.twoFactor.on && <Notice tone="warn">Set up 2FA for your own account to see codes. <Link href="/account#2fa" className={textLink}>Set up 2FA</Link></Notice>}
                  <Details
                    items={[
                      ["Code now", <LiveCode key="c" accountId={id} canOpen={a.canSeeCodes && !a.archivedAt} />],
                      ["Backup codes", totp.hasBackupCodes ? <Secret key="b" item={{ type: "account", id }} field="backup_codes" canOpen={a.canSeeCodes} /> : <span key="b" className="text-hint">None saved</span>],
                      ...(totp.notifyOwnerOnView ? [["Owners", "Are told about every look"] as [string, ReactNode]] : []),
                    ]}
                  />
                  {context && !a.archivedAt && (
                    <div className="flex flex-wrap gap-2 border-t border-line pt-4">
                      <AddTotp account={a} replace trigger={<Button variant="secondary">Replace</Button>} />
                      <ActionButton variant="danger" title={`Remove the 2FA of ${a.name}?`} action={removeTotpAction.bind(null, id)} confirm="The key and the backup codes are deleted from here and can't be brought back. Be sure that a phone still has it.">Remove</ActionButton>
                    </div>
                  )}
                </div>
              ) : <AddTotp account={a} />}
            </Card>
          )}
          {suggested.length > 0 && <SuggestedSites key={suggested.map((s) => s.site.id).join()} accountId={id} provider={a.provider} list={suggested} />}
          <LinkedSites account={a} opensSites={opensSites} manage={context && !a.archivedAt ? { others: accounts.filter((x) => x.id !== id).map(({ id, name, provider }) => ({ id, name, provider })), sites: sites.map(({ id, name }) => ({ id, name })) } : null} />
        </div>
        <div className="grid min-w-0 gap-4">
          <Card title="Can we get in?">
            <AccessBadge status={a.accessStatus} note={a.accessNote} />
            {responsible && <p className="mt-3 text-muted">Responsible: <span className="text-fg-2">{responsible}</span></p>}
          </Card>
          {manage && (
            <Card title="Who can see the password" actions={<GiveAccess item={{ type: "account", id }} given={manage[0][id]!} options={manage[1]} />}>
              <ul className="space-y-1 text-fg-2">{whoSees(manage[0][id]!, manage[1]).map((n) => <li key={n} className="wrap-anywhere">{n}</li>)}</ul>
            </Card>
          )}
          {manage && (
            <Card title="Access log" actions={<Link href={`/accounts/log?item=${id}`} className={textLink}>All</Link>}>
              {manage[2].length ? <ul className="space-y-3">{manage[2].map((e) => <EventLine key={e.id} event={e} tz={tz} short />)}</ul> : <p className="text-muted">Nobody opened it yet.</p>}
            </Card>
          )}
        </div>
      </div>
    </>
  );
}
