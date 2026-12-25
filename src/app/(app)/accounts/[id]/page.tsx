import { ExternalLink, Pencil, TriangleAlert } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { cache } from "react";
import { requirePage } from "@/core/auth/session";
import { UserError } from "@/core/errors";
import { can } from "@/core/permissions/can";
import { listSites } from "@/core/sites/service";
import { isUuid } from "@/core/validation";
import { setAccountAccessAction, setAccountArchivedAction } from "@/modules/vault/actions";
import { listVaultEvents } from "@/modules/vault/audit";
import { KIND_LABELS } from "@/modules/vault/constants";
import { suggest } from "@/modules/vault/match";
import { accessOptions, accountAccess, getAccount, listAccounts } from "@/modules/vault/service";
import { AccountDialog } from "@/modules/vault/ui/account-dialog";
import { AccessBadge } from "@/modules/vault/ui/labels";
import { LinkedSites } from "@/modules/vault/ui/linked-sites";
import { Secret } from "@/modules/vault/ui/secret";
import { SuggestedSites } from "@/modules/vault/ui/suggested-sites";
import { CopyButton } from "@/ui/copy-button";
import { Crumb } from "@/ui/crumbs";
import { ActionButton, FormDialog } from "@/ui/form";
import { formatDate } from "@/ui/format";
import { RelativeTime } from "@/ui/health";
import { Badge, Button, Card, Details, Notice, PageHeader, textLink } from "@/ui/kit";
import { PickList } from "@/ui/pick-list";
import { formContext } from "../context";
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
    context && Promise.all([accountAccess(user, id), accessOptions(user), listVaultEvents(user, { itemId: id, limit: 8 })]),
    context ? listAccounts(user) : [],
    context && opensSites ? listSites(user) : [],
  ]);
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
          <Card title="Signing in">
            {a.canReveal && !user.twoFactor.on && <div className="mb-4"><Notice tone="warn">Set up 2FA for your own account to open passwords. <Link href="/account#2fa" className={textLink}>Set up 2FA</Link></Notice></div>}
            <Details
              items={[
                ["Login page", a.loginUrl && <a href={a.loginUrl} target="_blank" rel="noreferrer" className={`${textLink} inline-flex items-center gap-1 wrap-anywhere`}>{new URL(a.loginUrl).host} <ExternalLink size={14} aria-hidden className="shrink-0" /></a>],
                ["Username", a.username && <span className="inline-flex items-center gap-1 wrap-anywhere">{a.username} <CopyButton text={a.username} what="Username" /></span>],
                ["Password", a.hasPassword ? (
                  <div className="space-y-1">
                    <Secret accountId={id} field="secret" canOpen={a.canReveal} />
                    {a.passwordChangedAt && <p className="type-hint text-hint">Saved <RelativeTime date={a.passwordChangedAt} exact={formatDate(a.passwordChangedAt, tz)} /></p>}
                  </div>
                ) : <span className="text-hint">None saved</span>],
                ["Private notes", a.hasNotes ? <Secret accountId={id} field="notes" canOpen={a.canReveal} /> : <span className="text-hint">None</span>],
              ]}
            />
          </Card>
          {suggested.length > 0 && <SuggestedSites key={suggested.map((s) => s.site.id).join()} accountId={id} provider={a.provider} list={suggested} />}
          <LinkedSites account={a} opensSites={opensSites} manage={context && !a.archivedAt ? { others: accounts.filter((x) => x.id !== id).map(({ id, name, provider }) => ({ id, name, provider })), sites: sites.map(({ id, name }) => ({ id, name })) } : null} />
        </div>
        <div className="grid min-w-0 gap-4">
          <Card title="Can we get in?">
            <AccessBadge status={a.accessStatus} note={a.accessNote} />
            {responsible && <p className="mt-3 text-muted">Responsible: <span className="text-fg-2">{responsible}</span></p>}
          </Card>
          {manage && <WhoCanSee id={id} given={manage[0]} options={manage[1]} />}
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

function WhoCanSee({ id, given, options: { people, teams } }: { id: string; given: Awaited<ReturnType<typeof accountAccess>>; options: Awaited<ReturnType<typeof accessOptions>> }) {
  const owners = people.filter((p) => p.isOwner);
  const names = [...given.flatMap((g) => g.team ?? []).map((t) => `${t} (team)`), ...given.flatMap((g) => (g.user && !owners.some((o) => o.id === g.userId) ? [g.user] : []))];
  return (
    <Card
      title="Who can see the password"
      actions={
        <FormDialog label="Change" icon={<Pencil />} compact title="Who can see the password" description="Owners always can. Others also need a role that may see passwords." action={setAccountAccessAction.bind(null, id)} submit="Save" done="Saved.">
          <PickList name="person" items={people.filter((p) => !p.isOwner).map((p) => ({ id: p.id, name: p.name, hint: p.role }))} chosen={given.flatMap((g) => g.userId ?? [])} search="Name or role" none={{ chosen: "Nobody is chosen.", found: "Nobody matches." }} className="max-h-52" />
          {teams.length > 0 && (
            <fieldset className="space-y-2">
              <legend className="type-label mb-2 text-fg-2">Teams</legend>
              {teams.map((t) => <label key={t.id} className="flex items-center gap-2 text-fg-2"><input type="checkbox" name="team" value={t.id} defaultChecked={given.some((g) => g.teamId === t.id)} /> {t.name}</label>)}
            </fieldset>
          )}
        </FormDialog>
      }
    >
      <ul className="space-y-1 text-fg-2">
        {names.map((n) => <li key={n} className="wrap-anywhere">{n}</li>)}
        <li className="text-muted">{owners.length === 1 ? `${owners[0]!.name} (Owner)` : "All Owners"}</li>
      </ul>
    </Card>
  );
}
